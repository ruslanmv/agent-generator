"""Check the local MCP gateway end to end over a real loopback socket.

    .venv/Scripts/python.exe scripts/dev/mcp_smoke.py      (Windows)
    .venv/bin/python scripts/dev/mcp_smoke.py              (Linux/macOS)

Starts a temporary backend with uvicorn on 127.0.0.1 (AG_AUTH_MODE=local,
AG_MCP_ENABLED=true, a throw-away SQLite database), then:

1. connects with the official MCP Python SDK client over Streamable HTTP, in both
   protocol modes, and lists the tools;
2. plans a draft with the rules planner (no model needed), approves its hash through
   the Studio REST endpoint as the person would, creates the agent with the approval
   reference, repeats the call (idempotent replay) and exports it;
3. checks that the hashes agree and that foreign Origin, forwarding headers and a
   foreign Host are refused.

Needs the backend's `mcp` extra (`pip install -e "./backend[mcp]"`). Nothing is mocked;
no model provider is contacted. Exits non-zero when a check fails.
"""

from __future__ import annotations

import asyncio
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parents[2]
ACCEPT = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def start_backend(workdir: Path, port: int) -> subprocess.Popen[bytes]:
    from cryptography.fernet import Fernet

    env = dict(os.environ)
    env.update(
        {
            "AG_ENV": "dev",
            "AG_AUTH_MODE": "local",
            "AG_MCP_ENABLED": "true",
            "AG_DATABASE_URL": f"sqlite+aiosqlite:///{(workdir / 'app.db').as_posix()}",
            "AG_DATA_DIR": str(workdir / "data"),
            "AG_SECRETS_KEY": Fernet.generate_key().decode(),
            "AG_PUBLIC_URL": f"http://127.0.0.1:{port}",
            "AG_PRODUCT_ANALYTICS": "false",
            "AG_LOG_LEVEL": "WARNING",
            # Run this checkout's code even when the venv's editable install points elsewhere.
            "PYTHONPATH": os.pathsep.join([str(ROOT / "src"), str(ROOT / "backend")]),
        }
    )
    log = open(workdir / "backend.log", "wb")  # noqa: SIM115 - closed when the process ends
    cmd = [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port)]
    return subprocess.Popen(cmd, cwd=ROOT / "backend", env=env, stdout=log, stderr=subprocess.STDOUT)


def wait_ready(base: str, proc: subprocess.Popen[bytes], workdir: Path) -> None:
    deadline = time.time() + 90
    while time.time() < deadline:
        if proc.poll() is not None:
            sys.exit("backend exited:\n" + (workdir / "backend.log").read_text(errors="replace")[-3000:])
        try:
            if httpx.get(f"{base}/readyz", timeout=2).status_code == 200:
                return
        except httpx.HTTPError:
            pass
        time.sleep(0.5)
    sys.exit("backend did not become ready in 90 s")


async def tool_flow(base: str) -> dict[str, Any]:
    import httpx2
    from mcp import Client
    from mcp.client.streamable_http import streamable_http_client

    out: dict[str, Any] = {}
    url = f"{base}/mcp"
    async with httpx2.AsyncClient(timeout=60) as http:
        async with Client(streamable_http_client(url, http_client=http), mode="legacy") as c:
            out["protocol_legacy"] = c.protocol_version
    async with httpx2.AsyncClient(timeout=60) as http:
        async with Client(streamable_http_client(url, http_client=http), mode="auto") as c:
            out["protocol_auto"] = c.protocol_version
            out["tools"] = sorted(t.name for t in (await c.list_tools()).tools)

            plan = await c.call_tool(
                "agent_plan", {"goal": "Summarise a support ticket and suggest a reply.", "planner": "rules"}
            )
            if plan.is_error:
                sys.exit(f"agent_plan failed: {plan.content[0].text}")
            draft = plan.structured_content
            out["draft_hash"] = draft["spec_hash"]

            # The person reviews the draft in Studio and approves the hash they saw.
            async with httpx.AsyncClient(base_url=base, timeout=30) as studio:
                review = (await studio.get(f"/api/v1/drafts/{draft['draft_id']}")).json()
                approved = await studio.post(
                    f"/api/v1/drafts/{draft['draft_id']}/approve", json={"spec_hash": review["spec_hash"]}
                )
                approved.raise_for_status()
                reference = approved.json()["approval_ref"]

            invented = await c.call_tool(
                "agent_create",
                {
                    "draft_id": draft["draft_id"],
                    "approved_hash": draft["spec_hash"],
                    "approval_ref": "apr_" + "z" * 30,
                    "idempotency_key": "smoke-key-0001",
                },
            )
            out["create_with_invented_reference"] = invented.structured_content["error"]["code"]
            args = {
                "draft_id": draft["draft_id"],
                "approved_hash": draft["spec_hash"],
                "approval_ref": reference,
                "idempotency_key": "smoke-key-0002",
            }
            created = await c.call_tool("agent_create", args)
            if created.is_error:
                sys.exit(f"agent_create failed: {created.content[0].text}")
            again = await c.call_tool("agent_create", args)
            out["created_hash"] = created.structured_content["spec_hash"]
            out["replayed"] = again.structured_content["replayed"]
            agent_id = created.structured_content["agent_id"]

            exported = await c.call_tool("agent_export", {"agent_id": agent_id})
            if exported.is_error:
                sys.exit(f"agent_export failed: {exported.content[0].text}")
            out["export_hash"] = exported.structured_content["spec_hash"]
            async with httpx.AsyncClient(base_url=base, timeout=30) as studio:
                download = await studio.get(f"/api/v1/agents/{agent_id}/export")
                out["rest_export_header"] = download.headers.get("x-agent-spec-hash")
    return out


def refusals(base: str, port: int) -> dict[str, Any]:
    body = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "smoke", "version": "0"}},
    }

    def post(url: str, headers: dict[str, str]) -> httpx.Response:
        return httpx.post(url, json=body, headers={**ACCEPT, **headers})

    raw = post(f"{base}/mcp", {})
    return {
        "raw_initialize": [raw.status_code, raw.json()["result"]["protocolVersion"], raw.headers.get("mcp-session-id")],
        "foreign_origin": post(f"{base}/mcp", {"Origin": "https://evil.example"}).status_code,
        "forwarded": post(f"{base}/mcp", {"X-Forwarded-For": "203.0.113.9"}).status_code,
        "foreign_host": post(f"http://localhost:{port}/mcp", {"Host": "evil.example"}).status_code,
    }


def main() -> None:
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    # On Windows the stopped server can hold app.db for a moment; leftovers are temp files.
    with tempfile.TemporaryDirectory(prefix="ag-mcp-smoke-", ignore_cleanup_errors=True) as tmp:
        workdir = Path(tmp)
        proc = start_backend(workdir, port)
        try:
            wait_ready(base, proc, workdir)
            result = asyncio.run(tool_flow(base))
            result.update(refusals(base, port))
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                proc.kill()
    print(json.dumps(result, indent=2))

    checks = {
        "ten tools": len(result["tools"]) == 10,
        "invented reference refused": result["create_with_invented_reference"] == "approval_not_found",
        "one hash everywhere": len(
            {result["draft_hash"], result["created_hash"], result["export_hash"], result["rest_export_header"]}
        )
        == 1,
        "retry replays": result["replayed"] is True,
        "stateless (no session id)": result["raw_initialize"][2] is None,
        "foreign origin refused": result["foreign_origin"] == 403,
        "forwarded request refused": result["forwarded"] == 403,
        "foreign host refused": result["foreign_host"] in (400, 421),
    }
    for name, passed in checks.items():
        print(f"{'ok  ' if passed else 'FAIL'} {name}")
    if not all(checks.values()):
        sys.exit(1)


if __name__ == "__main__":
    main()
