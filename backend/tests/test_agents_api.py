"""Planning, creating and versioning agents through the API."""

from __future__ import annotations

import copy
import json
from typing import Any

import pytest
from agent_generator.application.runtime_project import MANIFEST_PATH, verify_manifest
from agent_generator.testing.scripted_model import MODEL_ID, error_reply, text_reply
from sqlalchemy import select
from sqlalchemy.orm import undefer

from app.db.models.platform import AgentVersion
from app.db.session import get_sessionmaker

from .conftest import base_spec, connect, create_agent, with_tools

PLAN = "/api/v1/agents/plan"

# ── planning ─────────────────────────────────────────────────────────


async def test_rules_planner_is_named_as_such(client, alice):
    reply = await client.post(
        PLAN,
        json={"prompt": "Answer questions about our policy documents", "planner": "rules"},
        headers=alice,
    )
    body = reply.json()
    assert reply.status_code == 200 and body["planner"] == "rules"
    assert "without calling a model" in body["detail"]
    assert body["runnable"] is True and body["spec"]["knowledge"]["enabled"] is True


async def test_auto_without_a_model_says_why_it_used_rules(client, alice):
    body = (await client.post(PLAN, json={"prompt": "Translate short texts"}, headers=alice)).json()
    assert body["planner"] == "rules" and "No model was selected" in body["detail"]


async def test_model_planner_uses_the_chosen_model(client, alice, model):
    connection = await connect(client, alice, model)
    reply = await client.post(
        PLAN,
        json={"prompt": "Help me", "connection_id": connection, "model": MODEL_ID},
        headers=alice,
    )
    body = reply.json()
    assert reply.status_code == 200 and body["planner"] == "model"
    assert MODEL_ID in body["detail"] and body["spec"]["llm"]["model"] == MODEL_ID
    assert body["usage"]["model_calls"] == 1
    assert "ProjectSpec JSON" in model.requests[0]["messages"][-1]["content"]


async def test_model_failure_is_an_error_never_a_silent_keyword_draft(client, alice, model):
    connection = await connect(client, alice, model)
    body = {"prompt": "Help me", "planner": "model", "connection_id": connection, "model": MODEL_ID}
    model.script(error_reply(401))
    reply = await client.post(PLAN, json=body, headers=alice)
    assert reply.status_code == 502 and reply.json()["error"]["code"] == "provider_auth_failed"

    model.script(text_reply("no json here"), text_reply("still none"))
    reply = await client.post(PLAN, json={**body, "planner": "auto"}, headers=alice)
    assert reply.status_code == 422 and reply.json()["error"]["code"] == "planner_invalid_output"


async def test_model_planner_needs_a_model(client, alice):
    reply = await client.post(PLAN, json={"prompt": "Help me", "planner": "model"}, headers=alice)
    assert reply.status_code == 422 and reply.json()["error"]["code"] == "model_required"


async def test_planning_is_rate_limited(client, alice, set_env):
    set_env(rate_limit_plan_per_minute="2")
    body = {"prompt": "x", "planner": "rules"}
    for _ in range(2):
        assert (await client.post(PLAN, json=body, headers=alice)).status_code == 200
    assert (await client.post(PLAN, json=body, headers=alice)).status_code == 429


# ── the approved specification is what gets stored ───────────────────


async def test_the_approved_specification_is_stored_exactly(client, alice):
    plan = (
        await client.post(
            PLAN,
            json={"prompt": "Research fusion news and write a report", "planner": "rules"},
            headers=alice,
        )
    ).json()
    approved = copy.deepcopy(plan["spec"])
    # The user edits the draft before approving it.
    approved["instructions"] = 'Cite everything. Use "quotes" and unicode: żółć — 日本語.'
    approved["agents"][0]["goal"] = "Edited goal"
    approved["limits"]["max_steps"] = 3

    created = await client.post(
        "/api/v1/agents", json={"spec": approved, "planner": "rules"}, headers=alice
    )
    assert created.status_code == 201, created.text
    agent = created.json()
    assert agent["current_version"]["spec"] == approved
    assert agent["current_version"]["planner"] == "rules" and agent["version"] == 1

    fetched = (await client.get(f"/api/v1/agents/{agent['id']}", headers=alice)).json()
    assert fetched["current_version"]["spec"] == approved
    # The generated project carries the very same specification, and its manifest verifies.
    files = (await client.get(f"/api/v1/agents/{agent['id']}/files", headers=alice)).json()
    spec_path = next(f["path"] for f in files if f["path"].endswith("agent.spec.json"))
    content = (
        await client.get(
            f"/api/v1/agents/{agent['id']}/files/content", params={"path": spec_path}, headers=alice
        )
    ).json()
    assert json.loads(content["content"]) == approved
    async with get_sessionmaker()() as session:
        row = (
            await session.execute(select(AgentVersion).options(undefer(AgentVersion.files)))
        ).scalar_one()
    assert verify_manifest(row.files) == []
    assert (
        json.loads(row.files[MANIFEST_PATH])["spec_hash"] == agent["current_version"]["spec_hash"]
    )


async def test_editing_creates_a_new_version_and_never_changes_an_old_one(client, alice):
    agent = await create_agent(client, alice)
    v1 = (await client.get(f"/api/v1/agents/{agent['id']}/versions/1", headers=alice)).json()
    changed = base_spec(instructions="Second edition.")
    patched = await client.patch(
        f"/api/v1/agents/{agent['id']}", json={"spec": changed, "note": "tone"}, headers=alice
    )
    assert patched.status_code == 200 and patched.json()["version"] == 2
    assert patched.json()["current_version"]["spec"]["instructions"] == "Second edition."

    again = (await client.get(f"/api/v1/agents/{agent['id']}/versions/1", headers=alice)).json()
    assert again == v1 and again["spec"]["instructions"] == "Be brief."
    versions = (await client.get(f"/api/v1/agents/{agent['id']}/versions", headers=alice)).json()
    assert [(v["number"], v["note"]) for v in versions] == [(2, "tone"), (1, None)]
    assert versions[0]["spec_hash"] != versions[1]["spec_hash"]

    same = await client.patch(
        f"/api/v1/agents/{agent['id']}", json={"spec": changed}, headers=alice
    )
    assert same.json()["version"] == 2  # identical specification: no new version

    restored = await client.post(f"/api/v1/agents/{agent['id']}/versions/1/restore", headers=alice)
    assert restored.json()["version"] == 3
    assert restored.json()["current_version"]["spec"] == v1["spec"]
    assert restored.json()["current_version"]["note"] == "Restored from version 1"


async def test_versions_cannot_be_modified_in_the_database_layer(client, alice):
    await create_agent(client, alice)
    async with get_sessionmaker()() as session:
        version = (await session.execute(select(AgentVersion))).scalar_one()
        version.spec_json = "{}"
        with pytest.raises(RuntimeError, match="immutable"):
            await session.commit()


async def test_renaming_or_rebinding_does_not_create_a_version(client, alice, model):
    agent = await create_agent(client, alice)
    connection = await connect(client, alice, model)
    reply = await client.patch(
        f"/api/v1/agents/{agent['id']}",
        json={"name": "Renamed", "connection_id": connection},
        headers=alice,
    )
    body = reply.json()
    assert body["name"] == "Renamed" and body["version"] == 1
    assert body["connection"] == {"id": connection, "name": "Scripted", "kind": "local"}
    cleared = await client.patch(
        f"/api/v1/agents/{agent['id']}", json={"connection_id": ""}, headers=alice
    )
    assert cleared.json()["connection"] is None
    assert "Choose a model connection." in cleared.json()["setup_needed"]


# ── validation ───────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("mutate", "code", "fragment"),
    [
        (lambda s: s.update(name="Has Spaces"), "validation_failed", "pattern"),
        (lambda s: s["tasks"][0].update(agent_id="ghost"), "validation_failed", "unknown agent"),
        (lambda s: with_tools(s, "shell_exec"), "spec_not_runnable", "unknown template"),
        (
            lambda s: with_tools(s, "web_fetch"),
            "spec_not_runnable",
            "network access is not granted",
        ),
        (lambda s: with_tools(s, "knowledge_search"), "spec_not_runnable", "knowledge base"),
    ],
)
async def test_invalid_specifications_are_rejected_with_a_reason(
    client, alice, mutate, code, fragment
):
    spec = base_spec()
    mutate(spec)
    reply = await client.post("/api/v1/agents", json={"spec": spec}, headers=alice)
    assert reply.status_code == 422, reply.text
    error = reply.json()["error"]
    assert error["code"] == code
    assert fragment in (error["message"] + json.dumps(error.get("details")))
    assert (await client.get("/api/v1/agents", headers=alice)).json() == []


async def test_request_needs_exactly_one_of_spec_or_template(client, alice):
    assert (await client.post("/api/v1/agents", json={}, headers=alice)).status_code == 422
    both = await client.post(
        "/api/v1/agents",
        json={"spec": base_spec(), "template_id": "document-assistant"},
        headers=alice,
    )
    assert both.json()["error"]["code"] == "spec_or_template_required"
    missing = await client.post("/api/v1/agents", json={"template_id": "nope"}, headers=alice)
    assert missing.status_code == 404


async def test_user_text_in_a_specification_never_becomes_code(client, alice):
    spec = base_spec(
        instructions='"""\nimport os; os.system("touch /tmp/pwned")\n"""',
        description="x'; DROP TABLE users; --",
    )
    agent = await create_agent(client, alice, spec=spec)
    files = (await client.get(f"/api/v1/agents/{agent['id']}/files", headers=alice)).json()
    assert any(f["path"].endswith(".py") for f in files)
    for file in files:
        if file["path"].endswith(".py"):
            body = (
                await client.get(
                    f"/api/v1/agents/{agent['id']}/files/content",
                    params={"path": file["path"]},
                    headers=alice,
                )
            ).json()
            assert "os.system" not in body["content"], file["path"]
    assert (await client.get("/api/v1/agents", headers=alice)).json()[0]["description"] == spec[
        "description"
    ]


# ── templates, other frameworks ──────────────────────────────────────


async def test_create_from_a_template(client, alice, model):
    connection = await connect(client, alice, model)
    reply = await client.post(
        "/api/v1/agents",
        json={
            "template_id": "customer-support-assistant",
            "connection_id": connection,
            "model": MODEL_ID,
            "name": "Help Desk",
        },
        headers=alice,
    )
    agent = reply.json()
    assert reply.status_code == 201 and agent["name"] == "Help Desk"
    assert agent["template_id"] == "customer-support-assistant"
    assert agent["runnable"] is True and agent["current_version"]["planner"] == "template"
    assert agent["secrets_required"] == ["AGENT_WEBHOOK_URL"]
    assert agent["setup_needed"] == [
        "Upload at least one document.",
        "Add the secret AGENT_WEBHOOK_URL to enable all tools.",
    ]
    assert agent["current_version"]["spec"]["permissions"]["require_approval"] == ["escalate"]


async def test_other_frameworks_are_generated_for_export_but_not_runnable(client, alice, model):
    spec = base_spec(framework="crewai")
    reply = await client.post(
        "/api/v1/agents",
        json={"spec": spec, "connection_id": await connect(client, alice, model)},
        headers=alice,
    )
    agent = reply.json()
    assert reply.status_code == 201, reply.text
    assert agent["runnable"] is False and agent["framework"] == "crewai"
    assert any(
        "can be exported but not run" in e for e in agent["current_version"]["validation"]["errors"]
    )
    assert (await client.get(f"/api/v1/agents/{agent['id']}/files", headers=alice)).json()
    run = await client.post(
        f"/api/v1/agents/{agent['id']}/runs", json={"input": "hi"}, headers=alice
    )
    assert run.status_code == 409 and run.json()["error"]["code"] == "agent_not_runnable"
    publish = await client.post(f"/api/v1/agents/{agent['id']}/publish", headers=alice)
    assert publish.status_code == 409


# ── ownership, listing, deletion, limits ─────────────────────────────


async def test_agents_are_invisible_to_other_users(client, alice, bob):
    agent = await create_agent(client, alice)
    base = f"/api/v1/agents/{agent['id']}"
    checks: list[tuple[str, str, Any]] = [
        ("GET", base, None),
        ("PATCH", base, {"name": "stolen"}),
        ("DELETE", base, None),
        ("POST", f"{base}/duplicate", None),
        ("GET", f"{base}/versions", None),
        ("GET", f"{base}/versions/1", None),
        ("POST", f"{base}/versions/1/restore", None),
        ("GET", f"{base}/files", None),
        ("GET", f"{base}/export", None),
        ("POST", f"{base}/publish", None),
        ("GET", f"{base}/knowledge", None),
        ("POST", f"{base}/runs", {"input": "hi"}),
        ("POST", f"{base}/chat", {"message": "hi"}),
        ("GET", f"{base}/conversations", None),
    ]
    for method, path, body in checks:
        reply = await client.request(method, path, json=body, headers=bob)
        assert reply.status_code == 404, f"{method} {path} -> {reply.status_code}"
        assert reply.json()["error"]["code"] == "agent_not_found"
    assert (await client.get("/api/v1/agents", headers=bob)).json() == []
    assert (await client.get(base, headers=alice)).json()["name"] == agent["name"]


async def test_a_connection_of_another_user_cannot_be_used(client, alice, bob, model):
    connection = await connect(client, alice, model)
    reply = await client.post(
        "/api/v1/agents", json={"spec": base_spec(), "connection_id": connection}, headers=bob
    )
    assert reply.status_code == 404 and reply.json()["error"]["code"] == "connection_not_found"


async def test_list_search_duplicate_and_delete(client, alice):
    first = await create_agent(
        client, alice, spec=base_spec(name="invoice-helper", description="Reads invoices")
    )
    await create_agent(
        client, alice, spec=base_spec(name="poem-writer", description="Writes poems")
    )
    assert len((await client.get("/api/v1/agents", headers=alice)).json()) == 2
    found = (await client.get("/api/v1/agents?q=invoice", headers=alice)).json()
    assert [a["name"] for a in found] == ["Invoice Helper"]

    duplicate = (await client.post(f"/api/v1/agents/{first['id']}/duplicate", headers=alice)).json()
    assert duplicate["name"] == "Copy of Invoice Helper" and duplicate["id"] != first["id"]
    assert duplicate["current_version"]["spec"] == first["current_version"]["spec"]

    assert (await client.delete(f"/api/v1/agents/{first['id']}", headers=alice)).status_code == 204
    assert (await client.get(f"/api/v1/agents/{first['id']}", headers=alice)).status_code == 404
    async with get_sessionmaker()() as session:
        remaining = (await session.execute(select(AgentVersion.agent_id))).scalars().all()
    assert first["id"] not in remaining and len(remaining) == 2


async def test_agent_quota(client, alice, set_env):
    set_env(max_agents_per_user="1")
    await create_agent(client, alice)
    reply = await client.post("/api/v1/agents", json={"spec": base_spec()}, headers=alice)
    assert reply.status_code == 409 and reply.json()["error"]["code"] == "agent_limit_reached"


async def test_file_paths_are_looked_up_not_opened(client, alice):
    agent = await create_agent(client, alice)
    for path in ("../../etc/passwd", "/etc/passwd", "C:\\Windows\\win.ini", "src/../../secret"):
        reply = await client.get(
            f"/api/v1/agents/{agent['id']}/files/content", params={"path": path}, headers=alice
        )
        assert reply.status_code == 404 and reply.json()["error"]["code"] == "file_not_found"
