"""Helpers for the MCP tests.

``mcp_client`` connects the official SDK client to the real MCP server in-process.
Everything behind it is real (tool registry, services, database). The only stand-in is
the principal: the in-process connection has no HTTP request for the loopback guard to
inspect, so each client is given a fixed principal — exactly what the transport would
establish after authentication. Model calls go to the ScriptedModel TEST DOUBLE.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from mcp import Client

from app.mcp.principal import M1_SCOPES, Principal
from app.mcp.server import build_server

POLICY_GOAL = "Answer questions about our travel policy documents"


@asynccontextmanager
async def mcp_client(
    user_id: str, *, scopes: frozenset[str] = M1_SCOPES, mode: str = "auto"
) -> AsyncIterator[Client]:
    principal = Principal(user_id=user_id, client_id="test", scopes=scopes, via="in-process")
    server = build_server(lambda _ctx: principal)
    async with Client(server, mode=mode) as client:
        yield client


def ok(result: Any) -> dict[str, Any]:
    assert not result.is_error, result.content[0].text
    assert result.content and result.content[0].type == "text" and result.content[0].text
    return result.structured_content


def err(result: Any) -> dict[str, Any]:
    assert result.is_error, result.structured_content
    error = result.structured_content["error"]
    assert error["request_id"] and isinstance(error["retryable"], bool)
    assert error["code"] in result.content[0].text
    return error


async def plan(client: Client, **arguments: Any) -> dict[str, Any]:
    arguments.setdefault("goal", POLICY_GOAL)
    arguments.setdefault("planner", "rules")
    return ok(await client.call_tool("agent_plan", arguments))


async def approve(http: Any, headers: dict[str, str], draft_id: str, spec_hash: str) -> str:
    reply = await http.post(
        f"/api/v1/drafts/{draft_id}/approve", json={"spec_hash": spec_hash}, headers=headers
    )
    assert reply.status_code == 200, reply.text
    return reply.json()["approval_ref"]


async def create(
    client: Client, draft: dict[str, Any], approval_ref: str, key: str = "create-key-0001"
) -> Any:
    return await client.call_tool(
        "agent_create",
        {
            "draft_id": draft["draft_id"],
            "approved_hash": draft["spec_hash"],
            "approval_ref": approval_ref,
            "idempotency_key": key,
        },
    )
