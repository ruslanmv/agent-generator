"""Account data: preferences, personal templates, workspace export, privacy facts, audit.

Every endpoint is checked for isolation between two users (alice, bob): another user's
data answers 404 (or, for an id inside a request body, the same 422 as a missing id).
The scripted model is a TEST DOUBLE; it only backs the model connections used here.
"""

from __future__ import annotations

import base64
import json
from typing import Any

from agent_generator.domain.project_spec import KnowledgeSpec, LimitsSpec, MemorySpec
from sqlalchemy import func, select

from app.api import account as account_api
from app.api.account import NewAgentDefaults
from app.db.models.account import PersonalTemplate, UserPreferences
from app.db.session import get_sessionmaker

from .conftest import base_spec, connect, create_agent

PREFS = "/api/v1/preferences"
TEMPLATES = "/api/v1/personal-templates"
EXPORT = "/api/v1/account/export"
PRIVACY = "/api/v1/account/privacy"


def _prefs(**new_agent: Any) -> dict[str, Any]:
    return {
        "new_agent": {"planner": "auto", **new_agent},
        "ui": {"landing": "projects", "default_developer_mode": True},
        "shortcuts": {"sequences": False},
    }


# ── preferences ──────────────────────────────────────────────────────


async def test_preferences_default_when_nothing_was_saved(client, alice):
    reply = await client.get(PREFS, headers=alice)
    assert reply.status_code == 200, reply.text
    body = reply.json()
    assert body["new_agent"]["planner"] == "auto"
    assert body["new_agent"]["connection_id"] is None and body["new_agent"]["framework"] is None
    assert body["ui"] == {"landing": "auto", "default_developer_mode": False}
    assert body["shortcuts"] == {"sequences": True}
    assert body["updated_at"] is None and body["notices"] == []


async def test_preferences_need_a_session(client):
    assert (await client.get(PREFS)).status_code == 401
    assert (await client.put(PREFS, json=_prefs())).status_code == 401


async def test_preferences_round_trip_and_are_private(client, alice, bob, model):
    connection = await connect(client, alice, model)
    body = _prefs(
        framework="crewai",
        connection_id=connection,
        model="scripted-test-model",
        planner="model",
        max_steps=4,
        max_tool_calls=3,
        timeout_seconds=120,
        memory_turns=6,
        knowledge_top_k=5,
    )
    reply = await client.put(PREFS, json=body, headers=alice)
    assert reply.status_code == 200, reply.text
    saved = reply.json()
    assert saved["new_agent"] == body["new_agent"]
    assert saved["ui"] == body["ui"] and saved["shortcuts"] == body["shortcuts"]
    assert saved["updated_at"]

    assert (await client.get(PREFS, headers=alice)).json()["new_agent"] == body["new_agent"]
    # Bob still has the defaults.
    assert (await client.get(PREFS, headers=bob)).json()["new_agent"]["connection_id"] is None

    # Saving again replaces the document.
    again = await client.put(PREFS, json=_prefs(), headers=alice)
    assert again.json()["new_agent"]["framework"] is None
    async with get_sessionmaker()() as session:
        rows = (await session.execute(select(func.count()).select_from(UserPreferences))).scalar()
    assert rows == 1


async def test_preferences_refuse_unknown_fields(client, alice):
    top = {**_prefs(), "theme": "dark"}
    assert (await client.put(PREFS, json=top, headers=alice)).status_code == 422
    nested = _prefs()
    nested["new_agent"]["temperature"] = 0.3
    reply = await client.put(PREFS, json=nested, headers=alice)
    assert reply.status_code == 422 and reply.json()["error"]["code"] == "validation_failed"
    bad_landing = _prefs()
    bad_landing["ui"]["landing"] = "settings"
    assert (await client.put(PREFS, json=bad_landing, headers=alice)).status_code == 422


async def test_preferences_validate_bounds_and_combinations(client, alice, set_env):
    for field, value in (
        ("max_steps", 0),
        ("max_steps", 51),
        ("max_tool_calls", -1),
        ("timeout_seconds", 4),
        ("memory_turns", 201),
        ("knowledge_top_k", 21),
        ("framework", "autogen"),
        ("planner", "template"),
    ):
        reply = await client.put(PREFS, json=_prefs(**{field: value}), headers=alice)
        assert reply.status_code == 422, (field, value, reply.text)
    # A model without a connection means nothing.
    reply = await client.put(PREFS, json=_prefs(model="gpt-4o-mini"), headers=alice)
    assert reply.status_code == 422
    # The server caps every run; a longer default would have no effect.
    set_env(run_timeout_seconds_max="60")
    reply = await client.put(PREFS, json=_prefs(timeout_seconds=120), headers=alice)
    assert reply.status_code == 422
    assert reply.json()["error"]["code"] == "timeout_above_server_limit"
    assert (
        await client.put(PREFS, json=_prefs(timeout_seconds=60), headers=alice)
    ).status_code == 200


def test_default_bounds_match_the_specification():
    def bounds(model: Any, field: str) -> tuple[Any, Any]:
        schema = model.model_json_schema()["properties"][field]
        if "anyOf" in schema:
            schema = next(s for s in schema["anyOf"] if s.get("type") == "integer")
        return schema.get("minimum"), schema.get("maximum")

    pairs = {
        "max_steps": (LimitsSpec, "max_steps"),
        "max_tool_calls": (LimitsSpec, "max_tool_calls"),
        "timeout_seconds": (LimitsSpec, "timeout_seconds"),
        "memory_turns": (MemorySpec, "max_turns"),
        "knowledge_top_k": (KnowledgeSpec, "top_k"),
    }
    for field, (spec_model, spec_field) in pairs.items():
        assert bounds(NewAgentDefaults, field) == bounds(spec_model, spec_field), field


async def test_a_default_connection_must_belong_to_the_account(client, alice, bob, model):
    alices = await connect(client, alice, model)
    for connection_id in (alices, "00000000-0000-0000-0000-000000000000"):
        reply = await client.put(PREFS, json=_prefs(connection_id=connection_id), headers=bob)
        # Same answer for someone else's id and an unknown one.
        assert reply.status_code == 422, reply.text
        error = reply.json()["error"]
        assert error["code"] == "connection_not_found" and alices not in json.dumps(error)
    reply = await client.put(PREFS, json=_prefs(connection_id="managed"), headers=bob)
    assert reply.status_code == 422


async def test_managed_models_can_be_the_default_when_offered(client, alice, set_env):
    set_env(
        managed_llm_base_url="https://models.example.com/v1",
        managed_llm_models='["granite"]',
    )
    body = _prefs(connection_id="managed", model="granite")
    reply = await client.put(PREFS, json=body, headers=alice)
    assert reply.status_code == 200, reply.text
    assert reply.json()["new_agent"]["connection_id"] == "managed"


async def test_a_deleted_default_connection_is_reported_not_used(client, alice, model):
    connection = await connect(client, alice, model)
    await client.put(PREFS, json=_prefs(connection_id=connection, model="m"), headers=alice)
    assert (
        await client.delete(f"/api/v1/providers/{connection}", headers=alice)
    ).status_code == 204
    body = (await client.get(PREFS, headers=alice)).json()
    assert body["new_agent"]["connection_id"] is None and body["new_agent"]["model"] is None
    assert body["notices"] and "no longer exists" in body["notices"][0]


async def test_preferences_never_change_existing_agents(client, alice, model):
    agent = await create_agent(client, alice, model)
    before = (await client.get(f"/api/v1/agents/{agent['id']}", headers=alice)).json()
    other = await connect(client, alice, model, name="Other")
    body = _prefs(framework="crewai", connection_id=other, model="another-model", max_steps=2)
    assert (await client.put(PREFS, json=body, headers=alice)).status_code == 200
    after = (await client.get(f"/api/v1/agents/{agent['id']}", headers=alice)).json()
    assert after["connection_id"] == before["connection_id"] and after["model"] == before["model"]
    assert after["current_version"] == before["current_version"]


# ── personal templates ───────────────────────────────────────────────


async def test_save_an_agent_as_a_personal_template(client, alice, bob):
    agent = await create_agent(client, alice, spec=base_spec(description="Version one"))
    await client.patch(
        f"/api/v1/agents/{agent['id']}",
        json={"spec": base_spec(description="Version two")},
        headers=alice,
    )
    reply = await client.post(
        TEMPLATES,
        json={"name": "  My helper ", "description": "Short answers", "agent_id": agent["id"]},
        headers=alice,
    )
    assert reply.status_code == 201, reply.text
    current = reply.json()
    assert current["name"] == "My helper" and current["source_version"] == 2
    assert current["spec"]["description"] == "Version two"
    assert current["framework"] == "langgraph" and current["runnable"] is True
    assert current["agents"] == 1 and current["tasks"] == 1 and current["tools"] == []
    assert current["spec_hash"].startswith("sha256:")

    first = await client.post(
        TEMPLATES, json={"name": "v1", "agent_id": agent["id"], "version": 1}, headers=alice
    )
    assert first.status_code == 201 and first.json()["spec"]["description"] == "Version one"

    listed = (await client.get(TEMPLATES, headers=alice)).json()
    assert {t["name"] for t in listed} == {"My helper", "v1"}
    assert "spec" not in listed[0]
    assert (await client.get(TEMPLATES, headers=bob)).json() == []

    # Bob cannot save Alice's agent: it does not exist for him.
    stolen = await client.post(TEMPLATES, json={"name": "x", "agent_id": agent["id"]}, headers=bob)
    assert stolen.status_code == 404 and stolen.json()["error"]["code"] == "agent_not_found"


async def test_personal_templates_are_private(client, alice, bob):
    created = await client.post(
        TEMPLATES, json={"name": "Mine", "spec": base_spec()}, headers=alice
    )
    template_id = created.json()["id"]
    url = f"{TEMPLATES}/{template_id}"
    for reply in (
        await client.get(url, headers=bob),
        await client.patch(url, json={"name": "Hijacked"}, headers=bob),
        await client.delete(url, headers=bob),
    ):
        assert reply.status_code == 404 and reply.json()["error"]["code"] == "template_not_found"
    detail = (await client.get(url, headers=alice)).json()
    assert detail["name"] == "Mine" and detail["spec"]["name"] == "helper"


async def test_rename_and_delete_a_personal_template(client, alice):
    created = (
        await client.post(TEMPLATES, json={"name": "Draft", "spec": base_spec()}, headers=alice)
    ).json()
    url = f"{TEMPLATES}/{created['id']}"
    renamed = await client.patch(url, json={"name": "Final", "description": "Ready"}, headers=alice)
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "Final" and renamed.json()["description"] == "Ready"
    assert renamed.json()["spec_hash"] == created["spec_hash"]
    assert (await client.patch(url, json={"spec": base_spec()}, headers=alice)).status_code == 422
    assert (await client.delete(url, headers=alice)).status_code == 204
    assert (await client.get(url, headers=alice)).status_code == 404


async def test_personal_template_input_is_validated(client, alice):
    agent = await create_agent(client, alice)
    cases = [
        {"name": "x"},  # no source
        {"name": "x", "agent_id": agent["id"], "spec": base_spec()},  # two sources
        {"name": "x", "spec": base_spec(), "version": 1},  # version without agent
        {"name": "", "spec": base_spec()},
        {"name": "x", "spec": {**base_spec(), "framework": "autogen"}},
        {"name": "x", "spec": base_spec(), "owner_id": "someone"},  # unknown field
    ]
    for body in cases:
        assert (await client.post(TEMPLATES, json=body, headers=alice)).status_code == 422, body
    missing = await client.post(
        TEMPLATES, json={"name": "x", "agent_id": agent["id"], "version": 9}, headers=alice
    )
    assert missing.status_code == 404


async def test_personal_templates_have_a_limit(client, alice, monkeypatch):
    monkeypatch.setattr(account_api, "MAX_PERSONAL_TEMPLATES", 2)
    for name in ("a", "b"):
        body = {"name": name, "spec": base_spec()}
        assert (await client.post(TEMPLATES, json=body, headers=alice)).status_code == 201
    reply = await client.post(TEMPLATES, json={"name": "c", "spec": base_spec()}, headers=alice)
    assert reply.status_code == 409 and reply.json()["error"]["code"] == "template_limit_reached"


async def test_an_agent_can_be_created_from_a_personal_template(client, alice, model):
    source = await create_agent(client, alice, spec=base_spec(description="Reusable"))
    template = (
        await client.post(
            TEMPLATES, json={"name": "Reuse", "agent_id": source["id"]}, headers=alice
        )
    ).json()
    # Deleting the source agent keeps the template.
    assert (await client.delete(f"/api/v1/agents/{source['id']}", headers=alice)).status_code == 204
    detail = (await client.get(f"{TEMPLATES}/{template['id']}", headers=alice)).json()
    connection = await connect(client, alice, model)
    spec = detail["spec"]
    spec["llm"]["model"] = "scripted-test-model"
    reply = await client.post(
        "/api/v1/agents",
        json={
            "spec": spec,
            "name": "From my template",
            "connection_id": connection,
            "planner": "template",
            "note": "From personal template Reuse",
        },
        headers=alice,
    )
    assert reply.status_code == 201, reply.text
    agent = reply.json()
    assert agent["name"] == "From my template" and agent["current_version"]["planner"] == "template"
    assert agent["description"] == "Reusable"


# ── workspace export ─────────────────────────────────────────────────


async def test_workspace_export_contains_the_account_without_secrets(client, alice, bob, model):
    connection = await connect(client, alice, model, api_key="sk-very-secret-key")
    agent = await create_agent(client, alice, spec=base_spec(description="Exported agent"))
    await client.patch(
        f"/api/v1/agents/{agent['id']}", json={"connection_id": connection}, headers=alice
    )
    await client.put(
        f"/api/v1/agents/{agent['id']}/secrets/SERVICE_TOKEN",
        json={"value": "token-value-xyz"},
        headers=alice,
    )
    await client.post(
        f"/api/v1/agents/{agent['id']}/knowledge",
        files={"file": ("notes.txt", b"private document body", "text/plain")},
        headers=alice,
    )
    await client.post(TEMPLATES, json={"name": "T", "agent_id": agent["id"]}, headers=alice)
    await client.put(PREFS, json=_prefs(), headers=alice)
    await create_agent(client, bob, spec=base_spec(description="Bob's agent"))

    reply = await client.get(EXPORT, headers=alice)
    assert reply.status_code == 200, reply.text
    assert reply.headers["content-disposition"].startswith(
        'attachment; filename="agent-generator-workspace-'
    )
    text = reply.text
    body = reply.json()
    assert body["format"] == "agent-generator.workspace" and body["format_version"] == 1
    assert body["account"]["username"] == "alice"
    assert body["preferences"]["ui"]["landing"] == "projects"
    assert [c["has_key"] for c in body["connections"]] == [True]
    (exported,) = body["agents"]
    assert exported["description"] == "Exported agent" and exported["current_version"] == 1
    assert exported["versions"][0]["spec"]["description"] == "Exported agent"
    assert exported["secret_names"] == ["SERVICE_TOKEN"]
    (document,) = exported["knowledge_files"]
    assert document["filename"] == "notes.txt" and document["data_base64"] is None
    assert len(body["personal_templates"]) == 1
    # Never secret values, keys or document contents (unless asked for); never Bob's data.
    for forbidden in ("sk-very-secret-key", "token-value-xyz", "private document body", "Bob's"):
        assert forbidden not in text
    assert any("Secret values" in line for line in body["not_included"])

    with_docs = (await client.get(f"{EXPORT}?include_knowledge=true", headers=alice)).json()
    data = with_docs["agents"][0]["knowledge_files"][0]["data_base64"]
    assert base64.b64decode(data) == b"private document body"
    assert not any("contents of uploaded documents" in n for n in with_docs["not_included"])


async def test_workspace_export_refuses_too_many_document_bytes(client, alice, monkeypatch):
    agent = await create_agent(client, alice)
    await client.post(
        f"/api/v1/agents/{agent['id']}/knowledge",
        files={"file": ("a.txt", b"x" * 64, "text/plain")},
        headers=alice,
    )
    monkeypatch.setattr(account_api, "EXPORT_KNOWLEDGE_MAX_BYTES", 10)
    reply = await client.get(f"{EXPORT}?include_knowledge=true", headers=alice)
    assert reply.status_code == 413 and reply.json()["error"]["code"] == "export_too_large"
    assert (await client.get(EXPORT, headers=alice)).status_code == 200


async def test_an_empty_workspace_exports(client, bob):
    body = (await client.get(EXPORT, headers=bob)).json()
    assert body["agents"] == [] and body["connections"] == [] and body["personal_templates"] == []


# ── privacy facts ────────────────────────────────────────────────────


async def test_privacy_facts_follow_the_server_settings(client, alice, bob, set_env):
    await create_agent(client, alice)
    facts = (await client.get(PRIVACY, headers=alice)).json()
    analytics = facts["product_analytics"]
    assert analytics["enabled"] is True and analytics["controlled_by"] == "operator"
    assert analytics["setting"] == "AG_PRODUCT_ANALYTICS" and analytics["user_can_change"] is False
    assert analytics["your_events"] == {"agent_created": 1}
    assert "framework" in analytics["allowed_properties"]
    assert facts["audit_log"]["enabled"] is True and facts["audit_log"]["controlled_by"] == "always"
    assert facts["audit_log"]["your_records"] >= 1
    assert facts["error_reporting"]["enabled"] is False
    assert facts["tracing"]["enabled"] is False
    assert facts["retention"] == {
        "run_retention_days": 90,
        "automatic_deletion": True,
        "detail": facts["retention"]["detail"],
        "other_data": facts["retention"]["other_data"],
    }
    assert facts["published_agents"] == 0
    # Bob's counters are his own.
    bobs = (await client.get(PRIVACY, headers=bob)).json()
    assert bobs["product_analytics"]["your_events"] == {}
    assert bobs["audit_log"]["your_records"] == 0

    set_env(product_analytics="false", retention_days="0", sentry_dsn="https://k@sentry.example/1")
    facts = (await client.get(PRIVACY, headers=alice)).json()
    assert facts["product_analytics"]["enabled"] is False
    assert facts["error_reporting"]["enabled"] is True
    assert facts["retention"]["automatic_deletion"] is False
    assert "does not delete runs automatically" in facts["retention"]["detail"]

    set_env(retention_days="30", worker_mode="off")
    retention = (await client.get(PRIVACY, headers=alice)).json()["retention"]
    assert retention["run_retention_days"] == 30 and retention["automatic_deletion"] is False


# ── audit (administrators) ───────────────────────────────────────────


async def test_audit_filters_and_paging(client, alice, make_user):
    await create_agent(client, alice)
    await client.put(PREFS, json={"bogus": True}, headers=alice)  # 422, audited
    await client.put(PREFS, json=_prefs(), headers=alice)
    _, admin = await make_user("root", role="admin")
    assert (await client.get("/api/v1/admin/audit?actor=alice", headers=alice)).status_code == 403

    mine = (await client.get("/api/v1/admin/audit?actor=alice", headers=admin)).json()
    assert len(mine) == 3 and {r["actor_username"] for r in mine} == {"alice"}
    failed = (await client.get("/api/v1/admin/audit?status=4xx", headers=admin)).json()
    assert [(r["method"], r["status_code"]) for r in failed] == [("PUT", 422)]
    assert (await client.get("/api/v1/admin/audit?status=6xx", headers=admin)).status_code == 422

    first = (await client.get("/api/v1/admin/audit?actor=alice&limit=2", headers=admin)).json()
    rest = (
        await client.get(
            f"/api/v1/admin/audit?actor=alice&limit=2&after_id={first[-1]['id']}", headers=admin
        )
    ).json()
    assert len(first) == 2 and len(rest) == 1
    assert {r["id"] for r in first} | {r["id"] for r in rest} == {r["id"] for r in mine}
    unknown = await client.get("/api/v1/admin/audit?after_id=nope", headers=admin)
    assert unknown.status_code == 404


# ── account deletion ─────────────────────────────────────────────────


async def test_deleting_the_account_removes_preferences_and_templates(client, alice, bob):
    await client.put(PREFS, json=_prefs(), headers=alice)
    await client.post(TEMPLATES, json={"name": "a", "spec": base_spec()}, headers=alice)
    await client.post(TEMPLATES, json={"name": "b", "spec": base_spec()}, headers=bob)
    assert (await client.delete("/api/v1/account?confirm=delete", headers=alice)).status_code == 204
    async with get_sessionmaker()() as session:
        prefs = (await session.execute(select(func.count()).select_from(UserPreferences))).scalar()
        templates = (
            await session.execute(select(func.count()).select_from(PersonalTemplate))
        ).scalar()
    assert prefs == 0 and templates == 1
