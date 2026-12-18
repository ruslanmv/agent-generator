"""The ``/mcp`` switch and the M1 transport policy, without needing the MCP SDK.

* ``AG_MCP_ENABLED`` off (default): no route, and the SDK is never imported.
* On, but not a local single-user server (or behind a proxy): 503, platform unaffected.
* On, local, SDK missing: 503 naming the problem — the backend still starts.
* The loopback guard's decisions, request by request.
"""

from __future__ import annotations

import os
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

from app.mcp.guard import check_request
from app.settings import Settings

BACKEND = Path(__file__).resolve().parents[1]

_PROBE = textwrap.dedent(
    """
    import asyncio, importlib.abc, json, sys

    class BlockMcp(importlib.abc.MetaPathFinder):
        def find_spec(self, name, path=None, target=None):
            if name.split(".")[0] in ("mcp", "mcp_types"):
                raise ImportError("blocked by the test: " + name)
            return None

    sys.meta_path.insert(0, BlockMcp())

    from httpx import ASGITransport, AsyncClient
    from app.db.session import init_models
    from app.main import create_app

    async def main():
        await init_models()
        app = create_app()
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://localhost") as c:
            mcp = await c.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
            caps = await c.get("/api/v1/capabilities")
        is_json = mcp.headers.get("content-type", "").startswith("application/json")
        body = mcp.json() if is_json else {}
        print(json.dumps({
            "mcp_status": mcp.status_code,
            "mcp_code": (body.get("error") or {}).get("code"),
            "mcp_message": (body.get("error") or {}).get("message"),
            "capabilities_status": caps.status_code,
            "sdk_imported": any(m.split(".")[0] in ("mcp", "mcp_types") for m in sys.modules),
        }))

    asyncio.run(main())
    """
)


def _probe(tmp_path: Path, **env: str) -> dict:
    """Start the app in a fresh interpreter where importing the MCP SDK fails."""
    import json

    environment = {k: v for k, v in os.environ.items() if not k.startswith("AG_")}
    environment.update(
        {
            "AG_ENV": "test",
            "AG_JWT_SECRET": "x" * 40,
            "AG_DATABASE_URL": f"sqlite+aiosqlite:///{(tmp_path / 'probe.sqlite').as_posix()}",
            "AG_DATA_DIR": str(tmp_path / "data"),
            "AG_WORKER_MODE": "off",
            "AG_PUBLIC_URL": "http://localhost:5173",
            **{f"AG_{k.upper()}": v for k, v in env.items()},
        }
    )
    script = tmp_path / "probe.py"
    script.write_text(_PROBE, encoding="utf-8")
    done = subprocess.run(
        [sys.executable, str(script)],
        cwd=BACKEND,
        env=environment,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert done.returncode == 0, done.stderr[-3000:]
    return json.loads(done.stdout.strip().splitlines()[-1])


def test_flag_off_means_no_route_and_no_sdk(tmp_path):
    result = _probe(tmp_path, auth_mode="local")
    assert result["mcp_status"] == 404
    assert result["capabilities_status"] == 200
    assert result["sdk_imported"] is False


def test_flag_on_outside_local_mode_is_refused_without_the_sdk(tmp_path):
    result = _probe(tmp_path, auth_mode="password", mcp_enabled="true")
    assert result["mcp_status"] == 503 and result["mcp_code"] == "mcp_unavailable"
    assert "AG_AUTH_MODE=local" in result["mcp_message"]
    assert result["capabilities_status"] == 200  # the platform keeps working
    assert result["sdk_imported"] is False


def test_flag_on_without_the_sdk_installed_fails_closed(tmp_path):
    result = _probe(tmp_path, auth_mode="local", mcp_enabled="true")
    assert result["mcp_status"] == 503 and result["mcp_code"] == "mcp_unavailable"
    assert "not installed" in result["mcp_message"]
    assert result["capabilities_status"] == 200


async def test_flag_off_answers_404_in_process(client):
    reply = await client.post("/mcp", json={})
    assert reply.status_code == 404


async def test_web_app_never_serves_its_page_for_mcp(tmp_path, set_env):
    from httpx import ASGITransport, AsyncClient

    from app.db.session import init_models
    from app.main import create_app

    (tmp_path / "dist").mkdir()
    (tmp_path / "dist" / "index.html").write_text("<html>studio</html>", encoding="utf-8")
    set_env(spa_dir=str(tmp_path / "dist"))
    await init_models()
    transport = ASGITransport(app=create_app())
    async with AsyncClient(transport=transport, base_url="http://testserver") as c:
        assert (await c.get("/mcp")).status_code == 404
        assert (await c.get("/mcp/anything")).status_code == 404
        assert (await c.get("/review/drf_x")).text == "<html>studio</html>"


@pytest.mark.parametrize(
    ("changes", "status"),
    [
        ({}, None),
        ({"client": ("::1", 4000)}, None),
        ({"host": b"localhost"}, None),
        ({"origin": b"http://localhost:6274"}, None),
        ({"client": ("192.168.1.20", 4000)}, 403),
        ({"client": None}, 403),
        ({"host": b"evil.example:8000"}, 421),
        ({"host": b"127.0.0.1.nip.io:8000"}, 421),
        ({"host": b"testserver"}, 421),
        ({"host": b"localhost:notaport"}, 421),
        ({"origin": b"https://evil.example"}, 403),
        ({"origin": b"http://localhost.evil.example"}, 403),
        ({"origin": b"null"}, 403),
        ({"x-forwarded-for": b"203.0.113.9"}, 403),
        ({"forwarded": b"for=203.0.113.9"}, 403),
    ],
)
def test_loopback_guard(changes, status):
    settings = Settings(auth_mode="local")
    headers = {b"host": b"127.0.0.1:8000"}
    client = (
        changes.pop("client", ("127.0.0.1", 4000)) if "client" in changes else ("127.0.0.1", 4000)
    )
    headers.update({k.encode() if isinstance(k, str) else k: v for k, v in changes.items()})
    scope = {"type": "http", "headers": list(headers.items()), "client": client}
    refusal = check_request(scope, settings)
    assert (refusal.status if refusal else None) == status


@pytest.mark.parametrize(
    "settings",
    [
        Settings(auth_mode="password"),
        Settings(auth_mode="github"),
        Settings(auth_mode="local", trust_proxy=True),
    ],
)
def test_ineligible_deployments_are_refused_for_every_request(settings):
    scope = {"type": "http", "headers": [(b"host", b"127.0.0.1")], "client": ("127.0.0.1", 1)}
    refusal = check_request(scope, settings)
    assert refusal is not None and refusal.status == 503 and refusal.code == "mcp_unavailable"
