"""Framework catalogue and generation preview for the Studio creation wizard."""

from __future__ import annotations

from agent_generator.domain.capability_matrix import CAPABILITY_MATRIX
from agent_generator.domain.project_spec import FrameworkChoice

from .conftest import base_spec, with_tools

FRAMEWORKS = "/api/v1/frameworks"
PREVIEW = "/api/v1/agents/preview"


async def test_catalogue_lists_every_framework_with_what_this_server_really_does(client):
    reply = await client.get(FRAMEWORKS)
    assert reply.status_code == 200
    body = reply.json()
    by_id = {f["id"]: f for f in body["frameworks"]}
    assert set(by_id) == {
        "langgraph",
        "crewai",
        "crewai_flow",
        "react",
        "watsonx_orchestrate",
        "autogen",
        "strands",
        "llamaindex",
        "custom",
    }
    # Exactly one framework runs here, and it is the runtime's.
    assert [f["id"] for f in body["frameworks"] if f["support"] == "run"] == ["langgraph"]
    assert body["runnable_framework"] == "langgraph"
    # Every generated framework maps to a ProjectSpec value and reports the engine's own
    # artifact-mode table, not a separate list.
    for choice in FrameworkChoice:
        entry = by_id[choice.value]
        assert entry["spec_id"] == choice.value
        expected = [
            m
            for m in ("code_only", "yaml_only", "code_and_yaml")
            if CAPABILITY_MATRIX[choice.value][m]
        ]
        assert entry["artifact_modes"] == expected
    # Frameworks without a generator are explained, never offered as working.
    for missing in ("autogen", "strands", "llamaindex", "custom"):
        entry = by_id[missing]
        assert entry["support"] == "unavailable" and entry["spec_id"] is None
        assert entry["reason"] and entry["artifact_modes"] == []
    assert (
        by_id["crewai"]["support"] == "export"
        and "runs langgraph agents only" in by_id["crewai"]["reason"]
    )


async def test_patterns_offer_only_structures_the_runtime_executes(client):
    patterns = {p["id"]: p for p in (await client.get(FRAMEWORKS)).json()["patterns"]}
    assert {pid for pid, p in patterns.items() if p["available"]} == {
        "single",
        "sequential",
        "parallel",
    }
    assert patterns["supervisor"]["reason"] and patterns["group_chat"]["reason"]


async def test_preview_hash_and_files_equal_what_create_stores(client, alice):
    spec = base_spec()
    preview = await client.post(PREVIEW, json={"spec": spec}, headers=alice)
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["runnable"] is True and body["errors"] == []
    paths = {f["path"] for f in body["files"]}
    assert any(p.endswith("Dockerfile") for p in paths)
    assert all(f["size"] == len(f["content"].encode("utf-8")) for f in body["files"])

    created = await client.post("/api/v1/agents", json={"spec": spec}, headers=alice)
    assert created.status_code == 201
    agent = created.json()
    assert agent["current_version"]["spec_hash"] == body["spec_hash"]
    files = (await client.get(f"/api/v1/agents/{agent['id']}/files", headers=alice)).json()
    assert {f["path"] for f in files} == paths
    first = next(f for f in body["files"] if f["path"].endswith("Dockerfile"))
    stored = await client.get(
        f"/api/v1/agents/{agent['id']}/files/content", params={"path": first["path"]}, headers=alice
    )
    assert stored.json()["content"] == first["content"]


async def test_preview_saves_nothing(client, alice):
    assert (
        await client.post(PREVIEW, json={"spec": base_spec()}, headers=alice)
    ).status_code == 200
    assert (await client.get("/api/v1/agents", headers=alice)).json() == []


async def test_preview_of_an_export_only_framework_says_it_cannot_run(client, alice):
    body = (
        await client.post(PREVIEW, json={"spec": base_spec(framework="crewai")}, headers=alice)
    ).json()
    assert body["runnable"] is False and body["files"]
    framework = next(c for c in body["checks"] if c["area"] == "Framework")
    assert framework["status"] == "warn" and "export only" in framework["message"]


async def test_preview_reports_an_unsupported_artifact_mode(client, alice):
    spec = base_spec(framework="langgraph", artifact_mode="yaml_only")
    checks = (await client.post(PREVIEW, json={"spec": spec}, headers=alice)).json()["checks"]
    artifacts = next(c for c in checks if c["area"] == "Artifacts")
    assert artifacts["status"] == "err" and "supported: Code." in artifacts["message"]


async def test_preview_returns_runtime_errors_instead_of_files(client, alice):
    spec = with_tools(base_spec(), "no_such_tool")
    reply = await client.post(PREVIEW, json={"spec": spec}, headers=alice)
    assert reply.status_code == 200
    body = reply.json()
    assert body["runnable"] is False and body["files"] == [] and body["errors"]
    assert body["spec_hash"]


async def test_preview_rejects_an_invalid_specification(client, alice):
    spec = base_spec()
    spec["tasks"][0]["agent_id"] = "nobody"
    reply = await client.post(PREVIEW, json={"spec": spec}, headers=alice)
    assert reply.status_code == 422


async def test_per_agent_model_override_is_flagged_as_not_used_by_the_runtime(client, alice):
    spec = base_spec()
    spec["agents"][0]["llm_override"] = "other-model"
    checks = (await client.post(PREVIEW, json={"spec": spec}, headers=alice)).json()["checks"]
    model = next(c for c in checks if c["area"] == "Model")
    assert model["status"] == "warn" and "assistant" in model["message"]


async def test_preview_requires_sign_in(client):
    reply = await client.post(PREVIEW, json={"spec": base_spec()})
    assert reply.status_code == 401


async def test_mcp_wrapper_is_offered_only_where_a_generator_emits_one(client, alice):
    by_id = {f["id"]: f for f in (await client.get(FRAMEWORKS)).json()["frameworks"]}
    assert by_id["langgraph"]["mcp_wrapper"] is False  # the runnable project has none
    assert by_id["crewai"]["mcp_wrapper"] is True
    assert by_id["watsonx_orchestrate"]["mcp_wrapper"] is False
    spec = base_spec()
    spec["runtime"] = {"mcp_wrapper": True}
    checks = (await client.post(PREVIEW, json={"spec": spec}, headers=alice)).json()["checks"]
    mcp = next(c for c in checks if c["area"] == "MCP wrapper")
    assert mcp["status"] == "warn" and "no effect" in mcp["message"]
