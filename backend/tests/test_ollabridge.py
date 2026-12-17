"""OllaBridge pairing: remote (cloud or self-hosted) OllaBridge as a model connection.

``FakeOllaBridge`` is a TEST DOUBLE for an OllaBridge server: it answers
``/device/pair-simple`` and forwards the OpenAI-compatible ``/v1`` API to the scripted
model, which only accepts the token the pairing handed out. The real OllaBridge Cloud
was not reachable with a pairing code in this environment and is not covered here.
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

from app.db.models.platform import ProviderConnection, StoredSecret
from app.db.session import get_sessionmaker
from app.secrets import get_secrets_backend, provider_scope

from .conftest import create_agent, wait_for

V1 = "/api/v1/ollabridge"
OLD = "/api/ollabridge"
TOKEN = "ob-token-123"


class FakeOllaBridge:
    """TEST DOUBLE: pairing endpoint + OpenAI-compatible API proxied to a scripted model."""

    def __init__(self, upstream: ScriptedModel) -> None:
        self.token = TOKEN
        self.pair_calls: list[dict[str, Any]] = []
        outer = self
        upstream_root = upstream.base_url.removesuffix("/v1")

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args: Any) -> None:
                return

            def _send(
                self, status: int, body: bytes, content_type: str = "application/json"
            ) -> None:
                self.send_response(status)
                self.send_header("Content-Type", content_type)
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
                        self._send(
                            reply.status, reply.read(), reply.headers.get("Content-Type", "")
                        )
                except urllib.error.HTTPError as exc:
                    self._send(exc.code, exc.read(), exc.headers.get("Content-Type", ""))

            def do_GET(self) -> None:
                self._forward(None)

            def do_POST(self) -> None:
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                if self.path != "/device/pair-simple":
                    self._forward(body)
                    return
                payload = json.loads(body)
                outer.pair_calls.append(payload)
                code = payload.get("code")
                if code == "GOOD42":
                    self._send(200, json.dumps({"token": outer.token}).encode())
                elif code == "ALTKEY":
                    self._send(200, json.dumps({"access_token": outer.token}).encode())
                elif code == "EMPTY0":
                    self._send(200, b"{}")
                elif code == "BOOM00":
                    self._send(500, b'{"detail": "internal"}')
                else:
                    self._send(400, b'{"detail": "Pairing code expired"}')

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self._server.server_address[1]}"
        threading.Thread(target=self._server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()


@pytest.fixture
def secured() -> Iterator[ScriptedModel]:
    """Scripted model that only answers requests carrying the pairing token."""
    with ScriptedModel(api_key=TOKEN) as server:
        yield server


@pytest.fixture
def bridge(secured: ScriptedModel) -> Iterator[FakeOllaBridge]:
    server = FakeOllaBridge(secured)
    yield server
    server.close()


async def _pair(client: Any, headers: dict[str, str], bridge: FakeOllaBridge, **extra: Any) -> Any:
    body = {"code": "GOOD42", "server_url": bridge.url, **extra}
    return await client.post(f"{V1}/pair", json=body, headers=headers)


# ── pairing ──────────────────────────────────────────────────────────


async def test_pairing_creates_an_encrypted_model_connection(client, alice, bridge):
    assert (await client.get(f"{V1}/status", headers=alice)).json()["paired"] is False
    reply = await _pair(client, alice, bridge, name="My bridge")
    body = reply.json()
    assert reply.status_code == 201, reply.text
    assert body["paired"] is True and body["server_url"] == bridge.url
    connection = body["connection"]
    assert connection["kind"] == "ollabridge" and connection["name"] == "My bridge"
    assert connection["has_key"] is True and connection["base_url"] == f"{bridge.url}/v1"
    assert TOKEN not in reply.text
    assert bridge.pair_calls == [{"code": "GOOD42"}]

    status = (await client.get(f"{V1}/status", headers=alice)).json()
    assert status["paired"] is True and status["server_url"] == bridge.url
    assert [c["id"] for c in status["connections"]] == [connection["id"]]
    listed = (await client.get("/api/v1/providers", headers=alice)).json()
    assert [c["kind"] for c in listed["connections"]] == ["ollabridge"] and TOKEN not in json.dumps(
        listed
    )

    async with get_sessionmaker()() as session:
        stored = (await session.execute(select(StoredSecret))).scalar_one()
    assert stored.scope == f"provider-{connection['id']}" and TOKEN not in stored.ciphertext
    assert await get_secrets_backend().get(provider_scope(connection["id"]), "API_KEY") == TOKEN


async def test_an_agent_runs_on_the_paired_ollabridge(client, supervisor, alice, bridge, secured):
    agent = await create_agent(client, alice)
    paired = (await _pair(client, alice, bridge, agent_id=agent["id"])).json()
    assert paired["agent_id"] == agent["id"]
    detail = (await client.get(f"/api/v1/agents/{agent['id']}", headers=alice)).json()
    assert detail["connection"]["kind"] == "ollabridge"

    models = (await client.get(f"{V1}/models", headers=alice)).json()
    assert models == {
        "models": [MODEL_ID],
        "server_url": bridge.url,
        "connection_id": paired["connection"]["id"],
    }

    started = await client.post(
        f"/api/v1/agents/{agent['id']}/runs", json={"input": "hello [[notools]]"}, headers=alice
    )
    run = await wait_for(client, alice, started.json()["id"])
    # The scripted model rejects anything but the pairing token, so success proves it was sent.
    assert run["status"] == "succeeded", run
    assert secured.requests and run["usage"]["total_tokens"] > 0

    report = (
        await client.post(
            "/api/v1/providers/test",
            json={"connection_id": paired["connection"]["id"], "model": MODEL_ID},
            headers=alice,
        )
    ).json()
    assert report["ok"] is True


async def test_access_token_field_is_accepted(client, alice, bridge):
    reply = await _pair(client, alice, bridge, code="ALTKEY")
    assert reply.status_code == 201 and reply.json()["connection"]["has_key"] is True


async def test_pairing_again_refreshes_the_token_instead_of_adding_a_connection(
    client, alice, bridge
):
    first = (await _pair(client, alice, bridge)).json()["connection"]["id"]
    bridge.token = "ob-token-456"
    second = (await _pair(client, alice, bridge)).json()["connection"]["id"]
    assert second == first
    async with get_sessionmaker()() as session:
        assert (
            await session.execute(select(func.count()).select_from(ProviderConnection))
        ).scalar_one() == 1
    assert await get_secrets_backend().get(provider_scope(first), "API_KEY") == "ob-token-456"


@pytest.mark.parametrize(
    ("code", "status", "error"),
    [
        ("WRONG1", 400, "pairing_code_invalid"),
        ("BOOM00", 502, "ollabridge_failed"),
        ("EMPTY0", 502, "ollabridge_failed"),
    ],
)
async def test_failed_pairing_is_reported_and_stores_nothing(
    client, alice, bridge, code, status, error
):
    reply = await _pair(client, alice, bridge, code=code)
    assert reply.status_code == status and reply.json()["error"]["code"] == error
    assert (await client.get(f"{V1}/status", headers=alice)).json()["paired"] is False
    async with get_sessionmaker()() as session:
        assert (
            await session.execute(select(func.count()).select_from(StoredSecret))
        ).scalar_one() == 0


async def test_unreachable_or_unconfigured_server(client, alice):
    unreachable = await client.post(
        f"{V1}/pair", json={"code": "GOOD42", "server_url": "http://127.0.0.1:9"}, headers=alice
    )
    assert (
        unreachable.status_code == 502
        and unreachable.json()["error"]["code"] == "ollabridge_unreachable"
    )
    missing = await client.post(f"{V1}/pair", json={"code": "GOOD42"}, headers=alice)
    assert (
        missing.status_code == 503
        and missing.json()["error"]["code"] == "ollabridge_not_configured"
    )
    models = await client.get(f"{V1}/models", headers=alice)
    assert models.status_code == 409 and models.json()["error"]["code"] == "ollabridge_not_paired"
    assert (await client.post(f"{V1}/pair", json={"code": "x"}, headers=alice)).status_code == 422
    assert (await client.post(f"{V1}/pair", json={"code": "GOOD42"})).status_code == 401


# ── the operator's server (AG_OLLABRIDGE_URL) ────────────────────────


async def test_configured_server_is_the_default_and_is_trusted(
    client, supervisor, alice, bridge, set_env
):
    # Private addresses are refused for endpoints users name — but the operator's own
    # OllaBridge (often on the same private network) keeps working.
    set_env(ollabridge_url=bridge.url, allow_private_model_urls="false")
    status = (await client.get(f"{V1}/status", headers=alice)).json()
    assert status == {
        "paired": False,
        "server_url": None,
        "default_server_url": bridge.url,
        "connections": [],
    }
    assert (await client.get("/api/v1/providers", headers=alice)).json()[
        "ollabridge_available"
    ] is True

    refused = await _pair(client, alice, bridge)  # the same address, but named by the user
    assert (
        refused.status_code == 422 and refused.json()["error"]["code"] == "provider_url_not_allowed"
    )
    assert bridge.pair_calls == []

    agent = await create_agent(client, alice)
    paired = await client.post(
        f"{V1}/pair", json={"code": "GOOD42", "agent_id": agent["id"]}, headers=alice
    )
    assert paired.status_code == 201, paired.text
    started = await client.post(
        f"/api/v1/agents/{agent['id']}/runs", json={"input": "hello [[notools]]"}, headers=alice
    )
    assert (await wait_for(client, alice, started.json()["id"]))["status"] == "succeeded"


async def test_models_of_the_configured_server_without_a_pairing(client, alice, model, set_env):
    """A public tier answers without a token (stand-in: the unsecured scripted model)."""
    set_env(ollabridge_url=model.base_url.removesuffix("/v1"))
    listed = (await client.get(f"{V1}/models", headers=alice)).json()
    assert listed["models"] == [MODEL_ID] and listed["connection_id"] is None


async def test_models_error_when_the_server_wants_a_token(client, alice, secured, set_env):
    set_env(ollabridge_url=secured.base_url)
    reply = await client.get(f"{V1}/models", headers=alice)
    assert reply.status_code == 502 and reply.json()["error"]["code"] == "provider_auth_failed"


# ── unpairing ────────────────────────────────────────────────────────


async def test_unpair_forgets_the_token_and_unbinds_agents(client, alice, bridge):
    agent = await create_agent(client, alice)
    connection = (await _pair(client, alice, bridge, agent_id=agent["id"])).json()["connection"][
        "id"
    ]
    reply = await client.post(f"{V1}/unpair", json={"connection_id": connection}, headers=alice)
    assert reply.status_code == 200 and reply.json()["paired"] is False
    detail = (await client.get(f"/api/v1/agents/{agent['id']}", headers=alice)).json()
    assert detail["connection"] is None and "Choose a model connection." in detail["setup_needed"]
    async with get_sessionmaker()() as session:
        assert (
            await session.execute(select(func.count()).select_from(StoredSecret))
        ).scalar_one() == 0
        assert (
            await session.execute(select(func.count()).select_from(ProviderConnection))
        ).scalar_one() == 0
    again = await client.post(f"{V1}/unpair", headers=alice)  # nothing left: still fine
    assert again.status_code == 200 and again.json()["paired"] is False


async def test_unpair_without_a_body_forgets_every_pairing_but_no_other_connection(
    client, alice, bridge, model
):
    from .conftest import connect

    other = await connect(client, alice, model)
    await _pair(client, alice, bridge)
    reply = await client.post(f"{V1}/unpair", headers=alice)
    assert reply.json() == {
        "paired": False,
        "server_url": None,
        "default_server_url": None,
        "connections": [],
    }
    listed = (await client.get("/api/v1/providers", headers=alice)).json()["connections"]
    assert [c["id"] for c in listed] == [other]
    wrong_kind = await client.post(f"{V1}/unpair", json={"connection_id": other}, headers=alice)
    assert (
        wrong_kind.status_code == 409
        and wrong_kind.json()["error"]["code"] == "not_an_ollabridge_connection"
    )


async def test_unpairing_one_agent_keeps_a_pairing_other_agents_use(client, alice, bridge):
    first = await create_agent(client, alice)
    second = await create_agent(client, alice)
    connection = (await _pair(client, alice, bridge, agent_id=first["id"])).json()["connection"][
        "id"
    ]
    await client.patch(
        f"/api/v1/agents/{second['id']}", json={"connection_id": connection}, headers=alice
    )

    await client.post(f"{V1}/unpair", json={"agent_id": first["id"]}, headers=alice)
    assert (await client.get(f"/api/v1/agents/{first['id']}", headers=alice)).json()[
        "connection"
    ] is None
    assert (await client.get(f"/api/v1/agents/{second['id']}", headers=alice)).json()["connection"][
        "id"
    ] == connection
    await client.post(f"{V1}/unpair", json={"agent_id": second["id"]}, headers=alice)
    assert (await client.get(f"{V1}/status", headers=alice)).json()["paired"] is False


# ── isolation ────────────────────────────────────────────────────────


async def test_pairings_are_private_to_their_owner(client, alice, bob, bridge):
    agent = await create_agent(client, alice)
    connection = (await _pair(client, alice, bridge, agent_id=agent["id"])).json()["connection"][
        "id"
    ]
    assert (await client.get(f"{V1}/status", headers=bob)).json()["paired"] is False
    assert (
        await client.post(f"{V1}/unpair", json={"connection_id": connection}, headers=bob)
    ).status_code == 404
    assert (
        await client.get(f"{V1}/models?connection_id={connection}", headers=bob)
    ).status_code == 404
    onto_alices_agent = await _pair(client, bob, bridge, agent_id=agent["id"])
    assert (
        onto_alices_agent.status_code == 404
        and onto_alices_agent.json()["error"]["code"] == "agent_not_found"
    )
    assert len(bridge.pair_calls) == 1  # the code was not spent on a request that could not succeed
    await client.post(f"{V1}/unpair", headers=bob)  # Bob's "forget everything" touches only Bob
    assert (await client.get(f"{V1}/status", headers=alice)).json()["paired"] is True


# ── pre-1.0 paths ────────────────────────────────────────────────────


async def test_pre_1_0_project_scoped_calls_still_work(client, alice, bob, bridge):
    project = (await create_agent(client, alice))["id"]
    paired = await client.post(
        f"{OLD}/pair",
        json={"project_id": project, "code": "GOOD42", "server_url": bridge.url},
        headers=alice,
    )
    body = paired.json()
    assert paired.status_code == 200, paired.text
    assert (
        body["project_id"] == project
        and body["paired"] is True
        and body["server_url"] == bridge.url
    )

    status = (await client.get(f"{OLD}/status/{project}", headers=alice)).json()
    assert status == {"project_id": project, "paired": True, "server_url": bridge.url}
    assert (await client.get(f"{OLD}/status/{project}", headers=bob)).status_code == 404

    unpaired = await client.post(f"{OLD}/unpair", json={"project_id": project}, headers=alice)
    assert unpaired.status_code == 204
    status = (await client.get(f"{OLD}/status/{project}", headers=alice)).json()
    assert status == {"project_id": project, "paired": False, "server_url": None}


async def test_pre_1_0_account_wide_calls_match_the_demo_space(client, alice, bridge):
    """The web client's verbs: pair, status, models, unpair — without a project."""
    paired = await client.post(
        f"{OLD}/pair", json={"code": "GOOD42", "server_url": bridge.url}, headers=alice
    )
    assert paired.status_code == 200 and paired.json()["paired"] is True
    assert paired.json()["server_url"] == bridge.url
    status = (await client.get(f"{OLD}/status", headers=alice)).json()
    assert status["paired"] is True and status["server_url"] == bridge.url
    assert (await client.get(f"{OLD}/models", headers=alice)).json()["models"] == [MODEL_ID]
    unpaired = await client.post(f"{OLD}/unpair", headers=alice)
    assert unpaired.status_code == 200
    assert unpaired.json()["paired"] is False and unpaired.json()["server_url"] is None
