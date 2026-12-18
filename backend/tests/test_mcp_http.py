"""``/mcp`` over Streamable HTTP through the whole application (local mode, loopback).

The official SDK client talks to the real ASGI app — middleware, loopback guard,
SDK transport, tools, services, migrated database — via an in-process HTTP transport.
The application lifespan runs (migrations, the SDK session manager). Needs the
optional ``mcp`` extra.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import pytest

pytest.importorskip("mcp", reason="the optional 'mcp' extra is not installed")

import httpx  # noqa: E402
import httpx2  # noqa: E402
from mcp import Client  # noqa: E402
from mcp.client.streamable_http import streamable_http_client  # noqa: E402

from .mcp_support import POLICY_GOAL  # noqa: E402

BASE = "http://127.0.0.1:8000"
INIT = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
        "protocolVersion": "2025-06-18",
        "capabilities": {},
        "clientInfo": {"name": "raw-test", "version": "0"},
    },
}
ACCEPT = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


@asynccontextmanager
async def running_app(set_env: Any, **env: str) -> AsyncIterator[Any]:
    """The application in local mode with MCP on, its lifespan running."""
    set_env(auth_mode="local", mcp_enabled="true", worker_mode="off", public_url=BASE, **env)
    from app.main import create_app, lifespan

    app = create_app()
    async with lifespan(app):
        yield app


def sdk_client(app: Any, *, mode: str = "auto", peer: str = "127.0.0.1") -> Client:
    http = httpx2.AsyncClient(
        transport=httpx2.ASGITransport(app=app, client=(peer, 50000)), base_url=BASE
    )
    return Client(streamable_http_client(f"{BASE}/mcp", http_client=http), mode=mode)


def rest_client(app: Any, peer: str = "127.0.0.1") -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=(peer, 50001)), base_url=BASE
    )


async def test_round_trip_plan_approve_create_over_http(set_env):
    async with running_app(set_env) as app:
        async with sdk_client(app) as mcp:
            protocol = mcp.protocol_version
            names = {t.name for t in (await mcp.list_tools()).tools}
            profile = await mcp.call_tool("agent_get_profile", {})
            planned = await mcp.call_tool("agent_plan", {"goal": POLICY_GOAL, "planner": "rules"})
            draft = planned.structured_content
            async with rest_client(app) as rest:  # Studio, as the local person
                review = await rest.get(f"/api/v1/drafts/{draft['draft_id']}")
                approval = await rest.post(
                    f"/api/v1/drafts/{draft['draft_id']}/approve",
                    json={"spec_hash": draft["spec_hash"]},
                )
            created = await mcp.call_tool(
                "agent_create",
                {
                    "draft_id": draft["draft_id"],
                    "approved_hash": draft["spec_hash"],
                    "approval_ref": approval.json()["approval_ref"],
                    "idempotency_key": "http-create-0001",
                },
            )
        async with sdk_client(app, mode="legacy") as legacy:
            legacy_protocol = legacy.protocol_version
            listed = await legacy.call_tool("agent_list", {})
    assert protocol == "2026-07-28" and legacy_protocol == "2025-11-25"
    assert "agent_create" in names
    assert not profile.is_error and profile.structured_content["auth_mode"] == "local"
    assert profile.structured_content["client_id"] == "local"
    assert draft["review_url"] == f"{BASE}/review/{draft['draft_id']}"
    assert review.status_code == 200 and review.json()["spec_hash"] == draft["spec_hash"]
    assert approval.status_code == 200
    assert not created.is_error, created.content[0].text
    assert created.structured_content["spec_hash"] == draft["spec_hash"]
    assert [a["id"] for a in listed.structured_content["agents"]] == [
        created.structured_content["agent_id"]
    ]


async def test_stateless_json_transport_without_sessions(set_env):
    async with running_app(set_env) as app, rest_client(app) as http:
        reply = await http.post("/mcp", json=INIT, headers=ACCEPT)
        assert reply.status_code == 200
        assert reply.headers["content-type"].startswith("application/json")
        assert "mcp-session-id" not in reply.headers  # nothing to hijack
        body = reply.json()
        assert body["result"]["serverInfo"]["name"] == "agent-generator"
        assert body["result"]["protocolVersion"] == "2025-06-18"
        call = {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {"name": "agent_capabilities", "arguments": {}},
        }
        headers = {**ACCEPT, "MCP-Protocol-Version": "2025-06-18"}
        result = (await http.post("/mcp", json=call, headers=headers)).json()["result"]
        assert result["isError"] is False and result["structuredContent"]["gateway"]["milestone"]
        assert json.loads(json.dumps(result["content"]))[0]["type"] == "text"


@pytest.mark.parametrize(
    ("peer", "headers", "status"),
    [
        ("192.168.1.20", {}, 403),
        ("127.0.0.1", {"Origin": "https://evil.example"}, 403),
        ("127.0.0.1", {"X-Forwarded-For": "203.0.113.9"}, 403),
        ("127.0.0.1", {"Host": "testserver"}, 421),
    ],
)
async def test_non_local_requests_are_refused(set_env, peer, headers, status):
    async with running_app(set_env) as app, rest_client(app, peer=peer) as http:
        reply = await http.post("/mcp", json=INIT, headers={**ACCEPT, **headers})
    assert reply.status_code == status
    assert "result" not in reply.json()


async def test_dns_rebinding_host_is_refused_before_the_tools(set_env):
    async with running_app(set_env) as app, rest_client(app) as http:
        reply = await http.post("/mcp", json=INIT, headers={**ACCEPT, "Host": "evil.example"})
    # The platform's own local-mode host check answers first; either way, refused.
    assert reply.status_code in (400, 421)


async def test_oversized_body_is_refused(set_env):
    async with running_app(set_env, mcp_max_body_bytes="4096") as app, rest_client(app) as http:
        big = {**INIT, "params": {**INIT["params"], "padding": "x" * 8000}}
        reply = await http.post("/mcp", json=big, headers=ACCEPT)
    assert reply.status_code == 413


async def test_requests_are_rate_limited_per_principal(set_env):
    async with running_app(set_env, mcp_rate_limit_per_minute="2") as app, rest_client(app) as http:
        codes = [(await http.post("/mcp", json=INIT, headers=ACCEPT)).status_code for _ in range(3)]
        limited = await http.post("/mcp", json=INIT, headers=ACCEPT)
    assert codes[:2] == [200, 200] and codes[2] == 429
    assert limited.json()["error"]["code"] == "rate_limited" and "retry-after" in limited.headers


async def test_password_mode_refuses_even_from_loopback(set_env):
    set_env(auth_mode="password", mcp_enabled="true", worker_mode="off")
    from app.main import create_app, lifespan

    app = create_app()
    assert getattr(app.state, "mcp_gateway", None) is None
    async with lifespan(app), rest_client(app) as http:
        reply = await http.post("/mcp", json=INIT, headers=ACCEPT)
    assert reply.status_code == 503 and reply.json()["error"]["code"] == "mcp_unavailable"


async def test_gateway_without_lifespan_answers_503(set_env):
    set_env(auth_mode="local", mcp_enabled="true", worker_mode="off", public_url=BASE)
    from app.db.session import init_models
    from app.main import create_app

    await init_models()
    async with rest_client(create_app()) as http:
        reply = await http.post("/mcp", json=INIT, headers=ACCEPT)
    assert reply.status_code == 503 and reply.json()["error"]["code"] == "mcp_unavailable"
