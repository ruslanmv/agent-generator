"""MCP protocol behaviour through the official SDK client (in-process).

Discovery, schemas, annotations, structured + text results, malformed input and the
negotiated protocol versions. Needs the optional ``mcp`` extra.
"""

from __future__ import annotations

import pytest

pytest.importorskip("mcp", reason="the optional 'mcp' extra is not installed")

from mcp.shared.exceptions import MCPError  # noqa: E402

from app.mcp.principal import SCOPE_READ  # noqa: E402

from .mcp_support import err, mcp_client, ok, plan  # noqa: E402

EXPECTED_TOOLS = {
    "agent_capabilities",
    "agent_list_templates",
    "agent_get_profile",
    "agent_list_models",
    "agent_list",
    "agent_get",
    "agent_plan",
    "agent_validate",
    "agent_create",
    "agent_export",
}
NEVER_EXPOSED = ("delete", "secret", "approve", "credential", "matrix", "publish", "run")


@pytest.fixture
async def alice_id(client, make_user):
    return (await make_user("alice"))[0]


async def test_tools_are_listed_with_schemas_and_honest_annotations(alice_id):
    async with mcp_client(alice_id) as c:
        tools = {t.name: t for t in (await c.list_tools()).tools}
    assert set(tools) == EXPECTED_TOOLS
    assert not [n for n in tools if any(word in n for word in NEVER_EXPOSED)]
    for tool in tools.values():
        assert tool.input_schema["type"] == "object"
        assert tool.input_schema.get("additionalProperties") is False, tool.name
        assert tool.output_schema and tool.output_schema["type"] == "object"
        assert tool.description and tool.annotations is not None
        # Identity is never an argument.
        assert not {"owner_id", "user_id", "account_id"} & set(tool.input_schema["properties"])
    hints = {
        n: (
            t.annotations.read_only_hint,
            t.annotations.idempotent_hint,
            t.annotations.open_world_hint,
        )
        for n, t in tools.items()
    }
    assert hints["agent_plan"] == (False, False, True)  # stores a draft, may call a model
    assert hints["agent_create"] == (False, True, False)  # writes, idempotent per key
    assert hints["agent_export"][0] is False  # records an audit entry
    assert hints["agent_list_models"] == (True, True, True)  # refresh contacts a provider
    for name in ("agent_list", "agent_get", "agent_validate", "agent_capabilities"):
        assert hints[name][0] is True
    assert all(t.annotations.destructive_hint is False for t in tools.values())
    create_props = tools["agent_create"].input_schema["properties"]
    assert set(tools["agent_create"].input_schema["required"]) == {
        "draft_id",
        "approved_hash",
        "approval_ref",
        "idempotency_key",
    }
    assert "approved" not in create_props


async def test_results_are_structured_with_a_text_fallback(alice_id):
    async with mcp_client(alice_id) as c:
        caps = ok(await c.call_tool("agent_capabilities", {}))
        profile = ok(await c.call_tool("agent_get_profile", {}))
        templates = ok(await c.call_tool("agent_list_templates", {}))
        listing = await c.call_tool("agent_list", {})
    langgraph = next(f for f in caps["frameworks"] if f["id"] == "langgraph")
    assert langgraph["support"] == "run"
    assert langgraph["mcp_wrapper"] is False and langgraph["mcp_wrapper_reason"]
    assert caps["gateway"]["milestone"] == "M1"
    assert set(caps["gateway"]["not_implemented"]) >= {"agent_run", "agent_publish"}
    assert profile["account_id"] == alice_id and profile["display_name"] == "alice"
    assert templates["templates"] and all("requires" in t for t in templates["templates"])
    assert ok(listing) == {"agents": [], "next_cursor": None}
    assert listing.content[0].text == "No agents."


async def test_malformed_input_is_a_tool_error_the_model_can_fix(alice_id):
    async with mcp_client(alice_id) as c:
        missing = err(await c.call_tool("agent_validate", {}))
        extra = err(await c.call_tool("agent_list", {"owner_id": "someone-else"}))
        wrong_type = err(await c.call_tool("agent_list", {"limit": "lots"}))
        too_big = err(await c.call_tool("agent_list", {"limit": 10_000}))
        fake_consent = err(
            await c.call_tool(
                "agent_create",
                {
                    "draft_id": "drf_x",
                    "approved_hash": "sha256:" + "0" * 64,
                    "approval_ref": "apr_" + "x" * 20,
                    "idempotency_key": "key-00000001",
                    "approved": True,
                },
            )
        )
    for error in (missing, extra, wrong_type, too_big, fake_consent):
        assert error["code"] == "invalid_arguments" and error["retryable"] is False
        assert error["details"]
    assert extra["details"][0]["field"] == "owner_id"
    assert fake_consent["details"][0]["field"] == "approved"


async def test_unknown_tool_is_a_protocol_error(alice_id):
    async with mcp_client(alice_id) as c:
        with pytest.raises(MCPError) as caught:
            await c.call_tool("agent_delete", {"agent_id": "x"})
    assert caught.value.code == -32602


async def test_missing_scope_is_refused(alice_id):
    async with mcp_client(alice_id, scopes=frozenset({SCOPE_READ})) as c:
        error = err(await c.call_tool("agent_plan", {"goal": "x", "planner": "rules"}))
        ok(await c.call_tool("agent_list", {}))
    assert error["code"] == "insufficient_scope"


async def test_negotiated_protocol_versions(alice_id):
    """Record what the pinned SDK actually negotiates (see ADR-001)."""
    async with mcp_client(alice_id) as modern:
        assert modern.protocol_version == "2026-07-28"
        assert modern.server_info is not None and modern.server_info.name == "agent-generator"
        ok(await modern.call_tool("agent_capabilities", {}))
    async with mcp_client(alice_id, mode="legacy") as legacy:
        assert legacy.protocol_version == "2025-11-25"
        assert legacy.server_info.name == "agent-generator"
        draft = await plan(legacy)
    assert draft["draft_id"].startswith("drf_")


async def test_list_agents_paginates_with_an_opaque_cursor(client, make_user):
    from .conftest import base_spec

    uid, headers = await make_user("alice")
    for index in range(5):
        spec = base_spec(name=f"agent-{index}")
        assert (
            await client.post("/api/v1/agents", json={"spec": spec}, headers=headers)
        ).is_success
    seen: list[str] = []
    cursor = None
    async with mcp_client(uid) as c:
        for _ in range(3):
            args = {"limit": 2} | ({"cursor": cursor} if cursor else {})
            page = ok(await c.call_tool("agent_list", args))
            seen += [a["id"] for a in page["agents"]]
            cursor = page["next_cursor"]
            if cursor is None:
                break
        bad = err(await c.call_tool("agent_list", {"cursor": "not-a-cursor"}))
    rest = (await client.get("/api/v1/agents", headers=headers)).json()
    assert seen == [a["id"] for a in rest] and len(seen) == 5 and cursor is None
    assert bad["code"] == "invalid_arguments"
