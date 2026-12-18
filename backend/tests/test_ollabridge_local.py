"""A self-hosted OllaBridge gateway ("OllaBridge local") as a model connection.

``FakeGateway`` is a TEST DOUBLE for the self-hosted gateway that ``ollabridge start``
runs. It copies what a real gateway (OllaBridge 0.1.9) answered on 2026-12-18: a public
``/pair/info`` describing its auth mode, ``POST /pair`` taking ``{code, label}`` and
returning ``{ok, device_id, token}`` (401 for an unknown code), and 404 for the cloud's
``/device/pair-simple``. Its OpenAI-compatible ``/v1`` API is forwarded to the scripted
model.
"""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest
from agent_generator.testing.scripted_model import MODEL_ID, ScriptedModel
from sqlalchemy import func, select

from app.db.models.platform import StoredSecret
from app.db.session import get_sessionmaker
from app.secrets import get_secrets_backend, provider_scope

from .conftest import create_agent, wait_for

V1 = "/api/v1/ollabridge"
TOKEN = "gw-device-token-7"
GOOD_CODE = "482913"


class FakeGateway:
    """TEST DOUBLE: self-hosted OllaBridge pairing endpoints + ``/v1`` proxied upstream."""

    def __init__(self, upstream: ScriptedModel, *, local_trust: bool, pairing: bool) -> None:
        self.local_trust = local_trust
        self.pairing = pairing
        self.info_calls = 0
        self.pair_calls: list[dict[str, Any]] = []
        self.cloud_calls = 0
        outer = self
        upstream_root = upstream.base_url.removesuffix("/v1")

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args: Any) -> None:
                return

            def _send(self, status: int, payload: Any) -> None:
                body = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _forward(self, body: bytes | None) -> None:
                request = urllib.request.Request(
                    upstream_root + self.path, data=body, method=self.command
                )
                for name in ("Authorization", "Content-Type", "Accept"):
                    if self.headers.get(name):
                        request.add_header(name, self.headers[name])
                try:
                    with urllib.request.urlopen(request, timeout=30) as reply:
                        data, status = reply.read(), reply.status
                        content_type = reply.headers.get("Content-Type", "")
                except urllib.error.HTTPError as exc:
                    data, status = exc.read(), exc.code
                    content_type = exc.headers.get("Content-Type", "")
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self) -> None:
                if self.path != "/pair/info":
                    self._forward(None)
                    return
                outer.info_calls += 1
                mode = (
                    "local-trust"
                    if outer.local_trust
                    else ("pairing" if outer.pairing else "required")
                )
                self._send(
                    200,
                    {
                        "auth_mode": mode,
                        "pairing_enabled": outer.pairing,
                        "local_trust": outer.local_trust,
                        "pairing": outer.pairing,
                        "code_length": 6,
                        "code_ttl": 300,
                        "device_count": len(outer.pair_calls),
                        "pairing_available": outer.pairing,
                        "message": "",
                    },
                )

            def do_POST(self) -> None:
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                if self.path == "/device/pair-simple":
                    outer.cloud_calls += 1
                    self._send(404, {"detail": "Not Found"})
                elif self.path == "/pair":
                    payload = json.loads(body)
                    outer.pair_calls.append(payload)
                    if payload.get("code") == GOOD_CODE:
                        self._send(200, {"ok": True, "device_id": "dev-1", "token": TOKEN})
                    else:
                        self._send(401, {"detail": "Invalid or expired pairing code"})
                else:
                    self._forward(body)

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self._server.server_address[1]}"
        threading.Thread(target=self._server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()


@pytest.fixture
def secured() -> Iterator[ScriptedModel]:
    """Scripted model that only answers requests carrying the gateway's token."""
    with ScriptedModel(api_key=TOKEN) as server:
        yield server


@pytest.fixture
def trusting(model: ScriptedModel) -> Iterator[FakeGateway]:
    """A gateway in local-trust mode: requests from this computer need no credential."""
    gateway = FakeGateway(model, local_trust=True, pairing=False)
    yield gateway
    gateway.close()


@pytest.fixture
def pairing(secured: ScriptedModel) -> Iterator[FakeGateway]:
    gateway = FakeGateway(secured, local_trust=False, pairing=True)
    yield gateway
    gateway.close()


@pytest.fixture
def keyed(secured: ScriptedModel) -> Iterator[FakeGateway]:
    """A gateway in ``required`` mode: every request needs one of its API keys."""
    gateway = FakeGateway(secured, local_trust=False, pairing=False)
    yield gateway
    gateway.close()


async def _secret_rows() -> int:
    async with get_sessionmaker()() as session:
        return (await session.execute(select(func.count()).select_from(StoredSecret))).scalar_one()


async def _gateway_connections(client: Any, headers: dict[str, str]) -> list[dict[str, Any]]:
    listed = (await client.get("/api/v1/providers", headers=headers)).json()
    return [c for c in listed["connections"] if c["kind"] == "ollabridge"]


# ── looking for a gateway ────────────────────────────────────────────


async def test_check_finds_a_gateway_that_trusts_this_computer(client, alice, trusting):
    reply = await client.get(f"{V1}/local", params={"server_url": trusting.url}, headers=alice)
    assert reply.status_code == 200, reply.text
    assert reply.json() == {
        "server_url": trusting.url,
        "auth_mode": "local-trust",
        "needs": "nothing",
        "models": [MODEL_ID],
    }


async def test_check_says_what_a_locked_gateway_needs(client, alice, pairing, keyed):
    paired = await client.get(f"{V1}/local", params={"server_url": pairing.url}, headers=alice)
    assert paired.json()["needs"] == "pairing_code" and paired.json()["models"] == []
    locked = await client.get(f"{V1}/local", params={"server_url": keyed.url}, headers=alice)
    assert locked.json()["needs"] == "api_key" and locked.json()["auth_mode"] == "required"


async def test_check_refuses_an_address_that_is_not_a_gateway(client, alice, model):
    reply = await client.get(f"{V1}/local", params={"server_url": model.base_url}, headers=alice)
    assert reply.status_code == 422
    assert reply.json()["error"]["code"] == "not_an_ollabridge_gateway"


async def test_local_gateways_are_refused_where_private_addresses_are(
    client, alice, trusting, set_env
):
    set_env(ALLOW_PRIVATE_MODEL_URLS="false")
    checked = await client.get(f"{V1}/local", params={"server_url": trusting.url}, headers=alice)
    connected = await client.post(f"{V1}/local", json={"server_url": trusting.url}, headers=alice)
    for reply in (checked, connected):
        assert reply.status_code == 422
        assert reply.json()["error"]["code"] == "provider_url_not_allowed"
    assert trusting.info_calls == 0  # refused before any request left this server


async def test_the_gateway_endpoints_need_a_signed_in_user(client, trusting):
    reply = await client.get(f"{V1}/local", params={"server_url": trusting.url})
    assert reply.status_code == 401
    assert trusting.info_calls == 0


# ── connecting ───────────────────────────────────────────────────────


async def test_a_trusting_gateway_connects_without_a_credential_and_runs_an_agent(
    client, supervisor, alice, trusting, model
):
    agent = await create_agent(client, alice)
    reply = await client.post(
        f"{V1}/local", json={"server_url": trusting.url, "agent_id": agent["id"]}, headers=alice
    )
    assert reply.status_code == 201, reply.text
    body = reply.json()
    connection = body["connection"]
    assert body["server_url"] == trusting.url and body["agent_id"] == agent["id"]
    assert connection["kind"] == "ollabridge" and connection["name"] == "OllaBridge (local)"
    assert connection["has_key"] is False and connection["base_url"] == f"{trusting.url}/v1"
    assert await _secret_rows() == 0
    assert trusting.pair_calls == [] and trusting.cloud_calls == 0

    status = (await client.get(f"{V1}/status", headers=alice)).json()
    assert status["paired"] is True
    assert [c["id"] for c in status["connections"]] == [connection["id"]]

    started = await client.post(
        f"/api/v1/agents/{agent['id']}/runs", json={"input": "hello [[notools]]"}, headers=alice
    )
    run = await wait_for(client, alice, started.json()["id"])
    assert run["status"] == "succeeded", run
    assert model.requests  # the run went through the gateway to the model


async def test_connecting_the_same_gateway_again_keeps_one_connection(client, alice, trusting):
    first = await client.post(f"{V1}/local", json={"server_url": trusting.url}, headers=alice)
    second = await client.post(
        f"{V1}/local", json={"server_url": f"{trusting.url}/v1/"}, headers=alice
    )
    assert first.json()["connection"]["id"] == second.json()["connection"]["id"]
    assert len(await _gateway_connections(client, alice)) == 1


async def test_a_pairing_gateway_exchanges_its_code_at_pair(client, alice, pairing):
    url = f"{V1}/local"
    missing = await client.post(url, json={"server_url": pairing.url}, headers=alice)
    assert missing.status_code == 400
    assert missing.json()["error"]["code"] == "ollabridge_needs_pairing"

    wrong = await client.post(
        url, json={"server_url": pairing.url, "code": "000000"}, headers=alice
    )
    assert wrong.status_code == 400
    assert wrong.json()["error"]["code"] == "pairing_code_invalid"
    assert await _gateway_connections(client, alice) == []

    reply = await client.post(
        url, json={"server_url": pairing.url, "code": GOOD_CODE}, headers=alice
    )
    assert reply.status_code == 201, reply.text
    connection = reply.json()["connection"]
    assert connection["has_key"] is True and TOKEN not in reply.text
    assert pairing.pair_calls[-1] == {"code": GOOD_CODE, "label": "Agent Generator"}
    assert pairing.cloud_calls == 0
    stored = await get_secrets_backend().get(provider_scope(connection["id"]), "API_KEY")
    assert stored == TOKEN


async def test_a_keyed_gateway_saves_nothing_until_the_key_works(client, alice, keyed):
    url = f"{V1}/local"
    missing = await client.post(url, json={"server_url": keyed.url}, headers=alice)
    assert missing.json()["error"]["code"] == "ollabridge_needs_key"

    wrong = await client.post(url, json={"server_url": keyed.url, "api_key": "nope"}, headers=alice)
    assert wrong.status_code == 502, wrong.text
    assert await _gateway_connections(client, alice) == [] and await _secret_rows() == 0

    right = await client.post(url, json={"server_url": keyed.url, "api_key": TOKEN}, headers=alice)
    assert right.status_code == 201, right.text
    assert right.json()["connection"]["has_key"] is True and TOKEN not in right.text


async def test_pair_detects_a_self_hosted_gateway_and_uses_its_protocol(client, alice, pairing):
    """Regression: codes were always sent to the cloud's /device/pair-simple, which a
    self-hosted gateway answers with 404 ("code unknown or expired")."""
    reply = await client.post(
        f"{V1}/pair", json={"code": GOOD_CODE, "server_url": pairing.url}, headers=alice
    )
    assert reply.status_code == 201, reply.text
    assert pairing.pair_calls == [{"code": GOOD_CODE, "label": "Agent Generator"}]
    assert pairing.cloud_calls == 0
    assert reply.json()["connection"]["has_key"] is True


async def test_another_users_agent_cannot_be_bound(client, alice, bob, trusting):
    agent = await create_agent(client, bob)
    reply = await client.post(
        f"{V1}/local", json={"server_url": trusting.url, "agent_id": agent["id"]}, headers=alice
    )
    assert reply.status_code == 404
    assert await _gateway_connections(client, alice) == []
