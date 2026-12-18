"""Model connections, diagnostics, capabilities, templates, usage, health and account."""

from __future__ import annotations

import json
from typing import Any

import pytest
from agent_generator.testing.scripted_model import MODEL_ID, ScriptedModel, text_reply, tool_reply
from sqlalchemy import func, select

from app.db.models.audit import AuditEvent
from app.db.models.platform import (
    AgentVersion,
    KnowledgeFile,
    ProductEvent,
    ProviderConnection,
    StoredSecret,
)
from app.db.models.project import Project
from app.db.models.run import Run, RunEvent
from app.db.models.user import User
from app.db.session import get_sessionmaker

from .conftest import base_spec, connect, create_agent, wait_for

TEST = "/api/v1/providers/test"


def _by_id(report: dict[str, Any]) -> dict[str, str]:
    return {check["id"]: check["status"] for check in report["checks"]}


# ── diagnostics ──────────────────────────────────────────────────────


async def test_diagnostics_exercise_the_real_endpoint(client, alice, model):
    model.script(text_reply("ok"), text_reply("ok"), tool_reply("report_status", {"status": "ok"}))
    reply = await client.post(
        TEST, json={"base_url": model.base_url, "model": MODEL_ID}, headers=alice
    )
    report = reply.json()
    assert reply.status_code == 200 and report["ok"] is True
    assert _by_id(report) == {
        "connection": "pass",
        "authentication": "pass",
        "models": "pass",
        "compatibility": "pass",
        "streaming": "pass",
        "tool_calling": "pass",
    }
    assert report["models"] == [MODEL_ID]
    assert all(
        "latency_ms" in c for c in report["checks"] if c["id"] in ("connection", "compatibility")
    )
    # Three chat requests reached the endpoint: plain, streaming, tool call.
    assert len(model.requests) == 3
    assert model.requests[1]["stream"] is True and "tools" in model.requests[2]
    # Room for reasoning models to answer: with 16 tokens they replied with nothing.
    assert all(r["max_tokens"] >= 256 for r in model.requests)


async def test_diagnostics_warn_when_the_model_answers_in_text_instead_of_calling_the_tool(
    client, alice, model
):
    report = (
        await client.post(TEST, json={"base_url": model.base_url, "model": MODEL_ID}, headers=alice)
    ).json()
    tool_check = next(c for c in report["checks"] if c["id"] == "tool_calling")
    assert report["ok"] is True and tool_check["status"] == "warn"
    assert "instead of calling the tool" in tool_check["detail"]


async def test_diagnostics_report_rejected_credentials(client, alice):
    with ScriptedModel(api_key="right-key") as secured:
        bad = (
            await client.post(
                TEST,
                json={"base_url": secured.base_url, "api_key": "wrong", "model": MODEL_ID},
                headers=alice,
            )
        ).json()
        assert bad["ok"] is False
        assert _by_id(bad)["connection"] == "pass" and _by_id(bad)["authentication"] == "fail"
        assert _by_id(bad)["compatibility"] == "skipped"
        good = (
            await client.post(
                TEST,
                json={"base_url": secured.base_url, "api_key": "right-key", "model": MODEL_ID},
                headers=alice,
            )
        ).json()
        assert good["ok"] is True
        assert "right-key" not in json.dumps(good) and "wrong" not in json.dumps(bad)


async def test_diagnostics_report_an_unreachable_endpoint(client, alice):
    report = (
        await client.post(
            TEST, json={"base_url": "http://127.0.0.1:9", "model": "m"}, headers=alice
        )
    ).json()
    assert report["ok"] is False and _by_id(report)["connection"] == "fail"
    assert set(_by_id(report).values()) == {"fail", "skipped"}


async def test_diagnostics_report_a_model_the_endpoint_does_not_offer(client, alice, model):
    report = (
        await client.post(
            TEST, json={"base_url": model.base_url, "model": "gpt-imaginary"}, headers=alice
        )
    ).json()
    statuses = _by_id(report)
    assert (
        report["ok"] is False
        and statuses["models"] == "fail"
        and statuses["compatibility"] == "fail"
    )
    assert "gpt-imaginary" in next(c for c in report["checks"] if c["id"] == "models")["detail"]


async def test_diagnostics_warn_when_the_model_cannot_call_tools(client, alice):
    with ScriptedModel(tools_supported=False) as plain:
        report = (
            await client.post(
                TEST, json={"base_url": plain.base_url, "model": MODEL_ID}, headers=alice
            )
        ).json()
    assert report["ok"] is True  # usable, with a caveat
    tool_check = next(c for c in report["checks"] if c["id"] == "tool_calling")
    assert tool_check["status"] == "warn" and "prompted tool calls" in tool_check["detail"]


async def test_diagnostics_without_a_model_skip_the_chat_checks(client, alice, model):
    report = (await client.post(TEST, json={"base_url": model.base_url}, headers=alice)).json()
    statuses = _by_id(report)
    assert statuses["models"] == "pass" and statuses["compatibility"] == "skipped"
    assert report["ok"] is False and model.requests == []


async def test_saved_connection_diagnostics_are_remembered(client, alice, model):
    connection = await connect(client, alice, model)
    await client.post(TEST, json={"connection_id": connection, "model": MODEL_ID}, headers=alice)
    listed = (await client.get("/api/v1/providers", headers=alice)).json()
    saved = next(c for c in listed["connections"] if c["id"] == connection)
    assert saved["last_test"]["ok"] is True and saved["last_test"]["model"] == MODEL_ID
    models = (await client.get(f"/api/v1/providers/{connection}/models", headers=alice)).json()
    assert models == {"models": [MODEL_ID]}


# ── connections ──────────────────────────────────────────────────────


async def test_private_addresses_are_refused_unless_allowed(client, alice, model, set_env):
    set_env(allow_private_model_urls="false")
    for url in (
        model.base_url,
        "http://169.254.169.254/v1",
        "http://localhost:11434",
        "http://[::1]:8080/v1",
    ):
        reply = await client.post(
            "/api/v1/providers", json={"name": "x", "base_url": url}, headers=alice
        )
        assert reply.status_code == 422, url
        assert reply.json()["error"]["code"] == "provider_url_not_allowed"
        probe = await client.post(TEST, json={"base_url": url, "model": "m"}, headers=alice)
        assert probe.status_code == 422
    assert model.requests == []
    for url in ("ftp://example.com/v1", "file:///etc/passwd", "http://user:pw@example.com/v1"):
        reply = await client.post(
            "/api/v1/providers", json={"name": "x", "base_url": url}, headers=alice
        )
        assert reply.status_code == 422, url
    assert (await client.get("/api/v1/providers", headers=alice)).json()["local_allowed"] is False


async def test_a_saved_connection_is_rechecked_when_used(client, supervisor, alice, model, set_env):
    agent = await create_agent(client, alice, model)
    set_env(allow_private_model_urls="false")  # the operator tightens the policy later
    reply = await client.post(
        f"/api/v1/agents/{agent['id']}/runs", json={"input": "hi"}, headers=alice
    )
    assert reply.status_code == 422 and reply.json()["error"]["code"] == "provider_url_not_allowed"
    assert model.requests == []


async def test_api_keys_are_stored_encrypted_and_never_returned(client, alice, model):
    body = {
        "name": "Mine",
        "kind": "api_key",
        "base_url": model.base_url,
        "api_key": "sk-very-secret",
        "default_model": MODEL_ID,
    }
    created = await client.post("/api/v1/providers", json=body, headers=alice)
    connection = created.json()
    assert created.status_code == 201 and connection["has_key"] is True
    listed = await client.get("/api/v1/providers", headers=alice)
    assert "sk-very-secret" not in created.text and "sk-very-secret" not in listed.text
    async with get_sessionmaker()() as session:
        stored = (await session.execute(select(StoredSecret))).scalar_one()
        row = (await session.execute(select(ProviderConnection))).scalar_one()
    assert (
        stored.scope == f"provider-{connection['id']}" and "sk-very-secret" not in stored.ciphertext
    )
    assert not hasattr(row, "api_key")

    patched = await client.patch(
        f"/api/v1/providers/{connection['id']}",
        json={"api_key": "", "name": "Renamed"},
        headers=alice,
    )
    assert patched.json()["has_key"] is False and patched.json()["name"] == "Renamed"
    async with get_sessionmaker()() as session:
        assert (
            await session.execute(select(func.count()).select_from(StoredSecret))
        ).scalar_one() == 0


async def test_connections_are_private_and_deleting_one_unbinds_agents(client, alice, bob, model):
    agent = await create_agent(client, alice, model)
    connection = agent["connection"]["id"]
    assert (await client.get("/api/v1/providers", headers=bob)).json()["connections"] == []
    for method, path, body in (
        ("PATCH", f"/api/v1/providers/{connection}", {"name": "x"}),
        ("DELETE", f"/api/v1/providers/{connection}", None),
        ("GET", f"/api/v1/providers/{connection}/models", None),
        ("POST", TEST, {"connection_id": connection}),
    ):
        reply = await client.request(method, path, json=body, headers=bob)
        assert reply.status_code == 404, path
    assert (
        await client.delete(f"/api/v1/providers/{connection}", headers=alice)
    ).status_code == 204
    detail = (await client.get(f"/api/v1/agents/{agent['id']}", headers=alice)).json()
    assert detail["connection"] is None and "Choose a model connection." in detail["setup_needed"]


async def test_managed_models_are_offered_without_disclosing_the_operators_endpoint(
    client, supervisor, alice, model, set_env
):
    set_env(
        managed_llm_base_url=model.base_url,
        managed_llm_api_key="operator-key",
        managed_llm_models=json.dumps([MODEL_ID]),
        allow_private_model_urls="false",
    )
    listed = (await client.get("/api/v1/providers", headers=alice)).json()
    managed = listed["connections"][0]
    assert listed["managed_available"] is True and managed["kind"] == "managed"
    assert (
        managed["base_url"] is None
        and managed["models"] == [MODEL_ID]
        and managed["editable"] is False
    )
    assert "operator-key" not in json.dumps(listed) and model.base_url not in json.dumps(listed)

    created = await client.post(
        "/api/v1/agents", json={"spec": base_spec(), "connection_id": "managed"}, headers=alice
    )
    agent = created.json()
    assert agent["connection"]["kind"] == "managed"
    started = await client.post(
        f"/api/v1/agents/{agent['id']}/runs", json={"input": "hi [[notools]]"}, headers=alice
    )
    run = await wait_for(client, alice, started.json()["id"])
    assert run["status"] == "succeeded"


async def test_managed_connection_is_an_error_when_not_configured(client, alice):
    reply = await client.post(
        "/api/v1/agents", json={"spec": base_spec(), "connection_id": "managed"}, headers=alice
    )
    assert reply.status_code == 409 and reply.json()["error"]["code"] == "model_not_configured"


# ── capabilities, templates, usage ───────────────────────────────────


async def test_capabilities_describe_only_what_exists(client):
    body = (await client.get("/api/v1/capabilities")).json()
    assert {f["id"]: f["support"] for f in body["frameworks"]}["langgraph"] == "run"
    assert {f["support"] for f in body["frameworks"] if f["id"] != "langgraph"} == {"export"}
    tools = {t["name"]: t for t in body["tools"]}
    assert (
        tools["send_webhook"]["requires_approval"] is True
        and tools["send_webhook"]["writes"] is True
    )
    assert tools["calculator"]["network"] is False
    targets = {t["id"]: t for t in body["publish_targets"]}
    assert targets["api"]["available"] is True and targets["download"]["available"] is True
    assert targets["matrixhub"]["available"] is False and targets["matrixhub"]["reason"]
    assert body["marketplace_available"] is False and "process" in body["isolation"]
    assert body["knowledge_types"] == ["txt", "md", "csv", "pdf"]


async def test_templates_are_listed_with_their_requirements(client):
    listed = (await client.get("/api/v1/templates")).json()
    assert [t["id"] for t in listed] == [
        "document-assistant",
        "research-assistant",
        "customer-support-assistant",
        "data-analyst",
    ]
    assert all("spec" not in t and t["acceptance"] and t["example_inputs"] for t in listed)
    detail = (await client.get("/api/v1/templates/customer-support-assistant")).json()
    assert (
        detail["requires"]["credentials"] == ["AGENT_WEBHOOK_URL"]
        and detail["spec"]["framework"] == "langgraph"
    )
    assert (await client.get("/api/v1/templates/nope")).status_code == 404


async def test_marketplace_is_an_explicit_error_when_not_connected(client, alice):
    reply = await client.get("/api/v1/marketplace/agents", headers=alice)
    assert (
        reply.status_code == 503 and reply.json()["error"]["code"] == "marketplace_not_configured"
    )


async def test_usage_reflects_real_consumption(client, supervisor, alice, model, set_env):
    set_env(max_agents_per_user="7")
    agent = await create_agent(client, alice, model)
    started = await client.post(
        f"/api/v1/agents/{agent['id']}/runs", json={"input": "hi [[notools]]"}, headers=alice
    )
    run = await wait_for(client, alice, started.json()["id"])
    usage = (await client.get("/api/v1/usage", headers=alice)).json()
    assert usage["agents"] == {"used": 1, "limit": 7}
    assert usage["runs_today"]["used"] == 1 and usage["runs_30d"] == 1
    assert usage["tokens_30d"] == run["usage"]["total_tokens"] > 0
    assert usage["active_runs"]["used"] == 0 and usage["plan"] == "self-hosted"


# ── health, metrics, errors ──────────────────────────────────────────


async def test_health_endpoints(client, supervisor):
    assert (await client.get("/livez")).json()["status"] == "ok"
    ready = await client.get("/readyz")
    assert ready.status_code == 200 and ready.json()["checks"] == {"database": "ok", "worker": "ok"}
    assert (await client.get("/healthz")).status_code == 200


async def test_readiness_fails_without_a_worker_or_database(client, set_env, tmp_path):
    not_ready = await client.get("/readyz")  # embedded mode, but no supervisor is running
    assert not_ready.status_code == 503 and not_ready.json()["checks"]["worker"] == "stopped"

    from app.db.session import dispose_engine

    await dispose_engine()
    set_env(
        database_url=f"sqlite+aiosqlite:///{(tmp_path / 'missing-dir' / 'x.sqlite').as_posix()}",
        worker_mode="external",
    )
    await dispose_engine()
    broken = await client.get("/readyz")
    assert broken.status_code == 503 and broken.json()["checks"]["database"] == "unreachable"


async def test_metrics_report_real_counts(client, supervisor, alice, model, set_env):
    agent = await create_agent(client, alice, model)
    started = await client.post(
        f"/api/v1/agents/{agent['id']}/runs", json={"input": "hi [[notools]]"}, headers=alice
    )
    await wait_for(client, alice, started.json()["id"])
    text = (await client.get("/metrics")).text
    assert 'ag_runs{status="succeeded"} 1' in text and 'ag_runs{status="failed"} 0' in text
    assert "ag_agents 1" in text and "ag_queue_depth 0" in text and "ag_http_requests_total" in text

    set_env(metrics_token="scrape-me")
    assert (await client.get("/metrics")).status_code == 401
    assert (
        await client.get("/metrics", headers={"Authorization": "Bearer scrape-me"})
    ).status_code == 200
    set_env(metrics_token="", env="prod")
    assert (await client.get("/metrics")).status_code == 404


async def test_every_error_has_one_shape_and_a_request_id(client, alice):
    cases = [
        (await client.get("/api/v1/agents"), 401, "authentication_required"),
        (await client.get("/api/v1/agents/nope", headers=alice), 404, "agent_not_found"),
        (await client.get("/api/v1/nothing-here", headers=alice), 404, "not_found"),
        (
            await client.post("/api/v1/agents/plan", json={"prompt": ""}, headers=alice),
            422,
            "validation_failed",
        ),
        (await client.put("/api/v1/agents", headers=alice), 405, "method_not_allowed"),
    ]
    for reply, status, code in cases:
        error = reply.json()["error"]
        assert reply.status_code == status and error["code"] == code, reply.text
        assert error["message"] and error["request_id"] == reply.headers["x-request-id"]


async def test_request_ids_and_security_headers(client):
    reply = await client.get("/api/v1/capabilities", headers={"X-Request-Id": "trace-1234-abcd"})
    assert reply.headers["x-request-id"] == "trace-1234-abcd"
    assert (
        reply.headers["x-content-type-options"] == "nosniff"
        and reply.headers["x-frame-options"] == "DENY"
    )
    assert reply.headers["cache-control"] == "no-store"
    injected = await client.get(
        "/api/v1/capabilities", headers={"X-Request-Id": "bad id\twith spaces"}
    )
    assert injected.headers["x-request-id"] != "bad id\twith spaces"


async def test_unhandled_errors_do_not_leak_internals(client, alice, monkeypatch):
    from app.api import platform

    def boom() -> list[dict[str, Any]]:
        raise RuntimeError("secret internal detail: postgres://user:pw@db")

    monkeypatch.setattr(platform, "list_templates", boom)
    from httpx import ASGITransport, AsyncClient

    from app.main import create_app

    transport = ASGITransport(app=create_app(), raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url="http://testserver") as quiet:
        reply = await quiet.get("/api/v1/templates")
    assert reply.status_code == 500 and reply.json()["error"]["code"] == "internal_error"
    assert "secret internal detail" not in reply.text and "postgres" not in reply.text


# ── audit, admin, analytics ──────────────────────────────────────────


async def test_writes_are_audited_without_bodies(client, alice, make_user):
    agent = await create_agent(client, alice)
    async with get_sessionmaker()() as session:
        rows = (
            (await session.execute(select(AuditEvent).order_by(AuditEvent.created_at)))
            .scalars()
            .all()
        )
    created = next(r for r in rows if r.path == "/api/v1/agents")
    assert (
        created.method == "POST"
        and created.status_code == 201
        and created.actor_username == "alice"
    )
    assert agent["name"] not in json.dumps([r.path for r in rows])

    _, admin = await make_user("root", role="admin")
    assert (await client.get("/api/v1/admin/audit", headers=alice)).status_code == 403
    listed = (await client.get("/api/v1/admin/audit?path=/agents", headers=admin)).json()
    assert listed and listed[0]["method"] == "POST"


async def test_admin_overview_and_content_free_analytics(
    client, supervisor, alice, model, make_user
):
    agent = await create_agent(
        client, alice, model, base_spec(description="Top secret project Bluebird")
    )
    started = await client.post(
        f"/api/v1/agents/{agent['id']}/runs",
        json={"input": "confidential question [[notools]]"},
        headers=alice,
    )
    await wait_for(client, alice, started.json()["id"])
    _, admin = await make_user("root", role="admin")
    overview = (await client.get("/api/v1/admin/overview", headers=admin)).json()
    assert (
        overview["agents"] == 1
        and overview["runs_total"] == 1
        and overview["runs_24h"] == {"succeeded": 1}
    )
    assert overview["worker"]["running"] is True and overview["queue_depth"] == 0
    assert (
        overview["events_7d"]["agent_created"] == 1 and overview["events_7d"]["run_finished"] == 1
    )
    async with get_sessionmaker()() as session:
        events = (await session.execute(select(ProductEvent))).scalars().all()
    dump = json.dumps([[e.name, e.props] for e in events])
    assert "Bluebird" not in dump and "confidential" not in dump and model.base_url not in dump

    from app.settings import get_settings

    assert get_settings().product_analytics is True


async def test_analytics_can_be_switched_off(client, alice, set_env):
    set_env(product_analytics="false")
    await create_agent(client, alice)
    async with get_sessionmaker()() as session:
        assert (
            await session.execute(select(func.count()).select_from(ProductEvent))
        ).scalar_one() == 0


# ── account deletion ─────────────────────────────────────────────────


async def test_deleting_an_account_removes_everything_it_owned(
    client, supervisor, alice, bob, model
):
    agent = await create_agent(client, alice, model)
    await client.put(
        f"/api/v1/agents/{agent['id']}/secrets/TOKEN", json={"value": "s3cret"}, headers=alice
    )
    await client.post(
        f"/api/v1/agents/{agent['id']}/knowledge",
        files={"file": ("a.txt", b"hello world", "text/plain")},
        headers=alice,
    )
    started = await client.post(
        f"/api/v1/agents/{agent['id']}/runs", json={"input": "hi [[notools]]"}, headers=alice
    )
    await wait_for(client, alice, started.json()["id"])
    keep = await create_agent(client, bob)

    assert (await client.delete("/api/v1/account", headers=alice)).status_code == 422
    assert (await client.delete("/api/v1/account?confirm=delete", headers=alice)).status_code == 204
    assert (await client.get("/api/v1/auth/me", headers=alice)).status_code == 401

    async with get_sessionmaker()() as session:

        async def count(model_: Any, *where: Any) -> int:
            return (
                await session.execute(select(func.count()).select_from(model_).where(*where))
            ).scalar_one()

        assert await count(User, User.username == "alice") == 0
        assert await count(Project) == 1 and await count(AgentVersion) == 1
        assert await count(Run) == 0 and await count(RunEvent) == 0
        assert await count(KnowledgeFile) == 0 and await count(StoredSecret) == 0
        assert await count(ProviderConnection) == 0
        assert await count(AuditEvent, AuditEvent.actor_username == "alice") == 0
    assert (await client.get(f"/api/v1/agents/{keep['id']}", headers=bob)).status_code == 200


@pytest.mark.parametrize("path", ["/api/docs", "/api/openapi.json"])
async def test_api_reference_is_served(client, path):
    assert (await client.get(path)).status_code == 200
