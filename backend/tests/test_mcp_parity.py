"""REST and MCP answer from the same services (AGF-010 parity).

The tool adapter (``app.mcp.tools.invoke``) is called directly here — it needs no MCP
SDK — and compared with the REST answers for the same user and data. Model calls go
to the ScriptedModel TEST DOUBLE.
"""

from __future__ import annotations

import hashlib
from typing import Any

from agent_generator.application.runtime_project import spec_hash
from agent_generator.domain.project_spec import ProjectSpec
from agent_generator.testing.scripted_model import MODEL_ID

from app.mcp import tools
from app.mcp.principal import M1_SCOPES, Principal

from .conftest import base_spec, connect, create_agent

GOAL = "Answer questions about our travel policy documents"


async def call(uid: str, name: str, **arguments: Any) -> dict[str, Any]:
    principal = Principal(user_id=uid, client_id="test", scopes=M1_SCOPES, via="in-process")
    outcome = await tools.invoke(name, arguments, principal, "parity-request")
    assert outcome.ok, outcome.text
    return outcome.structured


async def test_capabilities_match(client, make_user):
    uid, headers = await make_user("alice")
    rest = (await client.get("/api/v1/capabilities", headers=headers)).json()
    mcp = await call(uid, "agent_capabilities")
    assert mcp["frameworks"] == rest["frameworks"]
    assert [t["name"] for t in mcp["tools"]] == [t["name"] for t in rest["tools"]]
    assert {t["name"]: t["requires_approval"] for t in mcp["tools"]} == {
        t["name"]: t["requires_approval"] for t in rest["tools"]
    }
    assert mcp["limits"] == rest["limits"] and mcp["server_version"] == rest["version"]


async def test_templates_match(client, make_user):
    uid, headers = await make_user("alice")
    rest = (await client.get("/api/v1/templates", headers=headers)).json()
    mcp = await call(uid, "agent_list_templates")
    assert [t["id"] for t in mcp["templates"]] == [t["id"] for t in rest]
    assert [t["requires"] for t in mcp["templates"]] == [t["requires"] for t in rest]


async def test_rules_plan_matches_and_draft_hash_is_the_spec_hash(client, make_user):
    uid, headers = await make_user("alice")
    rest = await client.post(
        "/api/v1/agents/plan", json={"prompt": GOAL, "planner": "rules"}, headers=headers
    )
    assert rest.status_code == 200
    draft = await call(uid, "agent_plan", goal=GOAL, planner="rules")
    body = rest.json()
    assert draft["planner"] == body["planner"] == "rules"
    assert draft["planner_detail"] == body["detail"]
    assert draft["spec_hash"] == spec_hash(ProjectSpec.model_validate(body["spec"]))
    assert draft["runnable"] == body["runnable"]


async def test_model_plan_matches(client, make_user, model):
    uid, headers = await make_user("alice")
    connection = await connect(client, headers, model)
    request = {"connection_id": connection, "model": MODEL_ID}
    rest = await client.post(
        "/api/v1/agents/plan", json={"prompt": "Help me", **request}, headers=headers
    )
    draft = await call(uid, "agent_plan", goal="Help me", **request)
    assert rest.status_code == 200 and rest.json()["planner"] == draft["planner"] == "model"
    assert draft["spec_hash"] == spec_hash(ProjectSpec.model_validate(rest.json()["spec"]))
    assert draft["usage"]["model_calls"] == rest.json()["usage"]["model_calls"] == 1


async def test_planning_shares_one_rate_limit(client, make_user, set_env):
    set_env(rate_limit_plan_per_minute="2")
    uid, headers = await make_user("alice")
    body = {"prompt": "x", "planner": "rules"}
    assert (await client.post("/api/v1/agents/plan", json=body, headers=headers)).status_code == 200
    await call(uid, "agent_plan", goal="x", planner="rules")
    assert (await client.post("/api/v1/agents/plan", json=body, headers=headers)).status_code == 429
    principal = Principal(user_id=uid, client_id="test", scopes=M1_SCOPES, via="in-process")
    limited = await tools.invoke("agent_plan", {"goal": "x", "planner": "rules"}, principal, "r")
    assert not limited.ok and limited.structured["error"]["code"] == "rate_limited"
    assert limited.structured["error"]["retryable"] is True


async def test_list_get_and_export_match(client, make_user, model):
    uid, headers = await make_user("alice")
    first = await create_agent(client, headers, model, spec=base_spec(name="first"))
    second = await create_agent(client, headers, spec=base_spec(name="second"))

    rest_list = (await client.get("/api/v1/agents", headers=headers)).json()
    mcp_list = await call(uid, "agent_list")
    assert [a["id"] for a in mcp_list["agents"]] == [a["id"] for a in rest_list]
    assert {a["id"] for a in rest_list} == {first["id"], second["id"]}
    for mcp_agent, rest_agent in zip(mcp_list["agents"], rest_list, strict=True):
        for key in ("name", "framework", "model", "runnable", "version", "published", "updated_at"):
            assert mcp_agent[key] == rest_agent[key], key

    rest_agent = (await client.get(f"/api/v1/agents/{second['id']}", headers=headers)).json()
    mcp_agent = await call(uid, "agent_get", agent_id=second["id"])
    assert mcp_agent["setup_needed"] == rest_agent["setup_needed"]
    assert mcp_agent["spec"] == rest_agent["current_version"]["spec"]
    assert mcp_agent["spec_hash"] == rest_agent["current_version"]["spec_hash"]
    assert mcp_agent["secrets_required"] == rest_agent["secrets_required"]
    assert mcp_agent["connection"] == rest_agent["connection"]

    downloads = [
        await client.get(f"/api/v1/agents/{first['id']}/export?version=1", headers=headers)
        for _ in range(2)
    ]
    assert downloads[0].content == downloads[1].content  # deterministic
    exported = await call(uid, "agent_export", agent_id=first["id"], version=1)
    assert (
        exported["archive_sha256"] == "sha256:" + hashlib.sha256(downloads[0].content).hexdigest()
    )
    assert exported["spec_hash"] == downloads[0].headers["X-Agent-Spec-Hash"]
    assert downloads[0].headers["Content-Disposition"] == (
        f'attachment; filename="{exported["filename"]}"'
    )


async def test_profile_matches_the_session(client, make_user):
    uid, headers = await make_user("alice")
    me = (await client.get("/api/v1/auth/me", headers=headers)).json()
    profile = await call(uid, "agent_get_profile")
    assert profile["account_id"] == me["id"] and profile["display_name"] == me["username"]
    assert "email" not in profile
