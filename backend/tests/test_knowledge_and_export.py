"""Knowledge (upload → index → retrieve → cite → delete), export and publishing."""

from __future__ import annotations

import asyncio
import io
import json
import subprocess
import sys
import zipfile
from typing import Any

import pytest
from agent_generator.application.runtime_project import verify_manifest
from agent_generator.testing.scripted_model import text_reply, tool_reply

from .conftest import base_spec, create_agent, events_of, wait_for, with_tools

POLICY = (
    b"Travel policy.\n\nHotels: the nightly cap is 180 euros in Copenhagen.\n\n"
    b"Meals: the daily allowance is 55 euros."
)
SALES = b"region,product,revenue\nnorth,widget,1200\nnorth,gadget,800\nsouth,widget,2000\n"


def _doc_spec() -> dict[str, Any]:
    spec = with_tools(base_spec(), "knowledge_search", "describe_table", "query_table")
    spec["knowledge"] = {"enabled": True, "top_k": 4}
    return spec


async def _upload(client, headers, agent_id, name, data, content_type="text/plain"):
    return await client.post(
        f"/api/v1/agents/{agent_id}/knowledge",
        files={"file": (name, data, content_type)},
        headers=headers,
    )


async def _search(client, headers, agent_id, query):
    return await client.post(
        f"/api/v1/agents/{agent_id}/knowledge/search", json={"query": query}, headers=headers
    )


# ── knowledge ────────────────────────────────────────────────────────


async def test_upload_index_search_and_delete(client, alice):
    agent = await create_agent(client, alice, spec=_doc_spec())
    assert "Upload at least one document." in agent["setup_needed"]
    uploaded = await _upload(client, alice, agent["id"], "policy.txt", POLICY)
    assert uploaded.status_code == 201
    file = uploaded.json()
    assert file["status"] == "ready" and file["passages"] >= 1 and file["size_bytes"] == len(POLICY)

    listing = (await client.get(f"/api/v1/agents/{agent['id']}/knowledge", headers=alice)).json()
    assert listing["enabled"] is True and [f["filename"] for f in listing["files"]] == [
        "policy.txt"
    ]
    assert listing["accepted_types"] == ["txt", "md", "csv", "pdf"] and listing[
        "total_bytes"
    ] == len(POLICY)

    hits = (await _search(client, alice, agent["id"], "hotel cap Copenhagen")).json()
    assert hits and "180 euros" in hits[0]["text"] and hits[0]["document"] == "policy.txt"

    path = f"/api/v1/agents/{agent['id']}/knowledge/{file['id']}"
    assert (await client.delete(path, headers=alice)).status_code == 204
    assert (await _search(client, alice, agent["id"], "hotel cap Copenhagen")).json() == []
    assert (await client.delete(path, headers=alice)).status_code == 404


async def test_a_run_answers_from_uploaded_documents_with_citations(
    client, supervisor, alice, model
):
    agent = await create_agent(client, alice, model, _doc_spec())
    await _upload(client, alice, agent["id"], "policy.txt", POLICY)
    model.script(
        tool_reply("knowledge_search", {"query": "hotel cap Copenhagen"}),
        text_reply("The cap is 180 euros per night [1]."),
    )
    started = await client.post(
        f"/api/v1/agents/{agent['id']}/runs", json={"input": "Hotel cap?"}, headers=alice
    )
    run = await wait_for(client, alice, started.json()["id"])
    assert run["status"] == "succeeded", run
    assert len(run["citations"]) == 1
    citation = run["citations"][0]
    assert citation["n"] == 1 and citation["title"] == "policy.txt" and citation["cited"] is True
    result = next(
        e for e in await events_of(client, alice, run["id"]) if e["type"] == "tool_result"
    )["data"]
    assert "180 euros" in result["output"]


async def test_csv_tables_are_available_to_the_table_tools(client, supervisor, alice, model):
    agent = await create_agent(client, alice, model, _doc_spec())
    assert (await _upload(client, alice, agent["id"], "sales.csv", SALES, "text/csv")).json()[
        "status"
    ] == "ready"
    model.script(
        tool_reply(
            "query_table",
            {
                "table": "sales.csv",
                "group_by": ["region"],
                "aggregations": [{"column": "revenue", "op": "sum"}],
            },
        ),
        text_reply("North 2000, south 2000."),
    )
    started = await client.post(
        f"/api/v1/agents/{agent['id']}/runs", json={"input": "Revenue by region"}, headers=alice
    )
    run = await wait_for(client, alice, started.json()["id"])
    result = next(
        e for e in await events_of(client, alice, run["id"]) if e["type"] == "tool_result"
    )["data"]
    assert (
        result["ok"] is True
        and "north | 2000" in result["output"]
        and "south | 2000" in result["output"]
    )


@pytest.mark.parametrize(
    ("name", "data", "status", "code"),
    [
        ("malware.exe", b"MZ\x90", 415, "unsupported_file_type"),
        ("noextension", b"hello", 415, "unsupported_file_type"),
        ("empty.txt", b"", 422, "file_empty"),
        ("big.txt", b"x" * 3000, 413, "file_too_large"),
    ],
)
async def test_uploads_are_validated(client, alice, set_env, name, data, status, code):
    set_env(max_upload_bytes="2048")
    agent = await create_agent(client, alice, spec=_doc_spec())
    reply = await _upload(client, alice, agent["id"], name, data)
    assert reply.status_code == status and reply.json()["error"]["code"] == code
    assert (await client.get(f"/api/v1/agents/{agent['id']}/knowledge", headers=alice)).json()[
        "files"
    ] == []


async def test_unreadable_file_is_reported_as_failed_and_not_kept(client, alice):
    agent = await create_agent(client, alice, spec=_doc_spec())
    reply = await _upload(
        client, alice, agent["id"], "scan.pdf", b"%PDF-1.4 not really a pdf", "application/pdf"
    )
    body = reply.json()
    assert reply.status_code == 201 and body["status"] == "failed" and body["passages"] == 0
    assert "could not be read" in body["error"]
    assert (await _search(client, alice, agent["id"], "pdf")).json() == []


async def test_file_names_cannot_escape_or_collide(client, alice):
    agent = await create_agent(client, alice, spec=_doc_spec())
    reply = await _upload(client, alice, agent["id"], "../../../etc/cron.d/evil.txt", POLICY)
    assert reply.status_code == 201 and reply.json()["filename"] == "evil.txt"
    windows = await _upload(client, alice, agent["id"], "C:\\Users\\x\\notes.md", POLICY)
    assert windows.json()["filename"] == "notes.md"
    duplicate = await _upload(client, alice, agent["id"], "evil.txt", POLICY)
    assert duplicate.status_code == 409 and duplicate.json()["error"]["code"] == "file_exists"


async def test_knowledge_limits(client, alice, set_env):
    set_env(max_knowledge_files_per_agent="1")
    agent = await create_agent(client, alice, spec=_doc_spec())
    assert (await _upload(client, alice, agent["id"], "a.txt", POLICY)).status_code == 201
    over = await _upload(client, alice, agent["id"], "b.txt", POLICY)
    assert over.status_code == 409 and over.json()["error"]["code"] == "knowledge_file_limit"
    set_env(max_knowledge_files_per_agent="5", max_knowledge_bytes_per_agent="1024")
    full = await _upload(client, alice, agent["id"], "c.txt", b"y" * 1000)
    assert full.status_code == 409 and full.json()["error"]["code"] == "knowledge_size_limit"


async def test_documents_are_private_to_their_owner_and_agent(
    client, supervisor, alice, bob, model
):
    mine = await create_agent(client, alice, model, _doc_spec())
    file = (await _upload(client, alice, mine["id"], "policy.txt", POLICY)).json()
    base = f"/api/v1/agents/{mine['id']}/knowledge"
    assert (await client.get(base, headers=bob)).status_code == 404
    assert (await _upload(client, bob, mine["id"], "x.txt", POLICY)).status_code == 404
    assert (await _search(client, bob, mine["id"], "hotel")).status_code == 404
    assert (await client.delete(f"{base}/{file['id']}", headers=bob)).status_code == 404

    # Bob's own agent — same question, same model — sees none of Alice's documents.
    theirs = await create_agent(client, bob, model, _doc_spec())
    cross = await client.delete(
        f"/api/v1/agents/{theirs['id']}/knowledge/{file['id']}", headers=bob
    )
    assert cross.status_code == 404  # a file id from another agent is not addressable
    assert (await _search(client, bob, theirs["id"], "hotel cap")).json() == []
    model.script(
        tool_reply("knowledge_search", {"query": "hotel cap Copenhagen"}),
        text_reply("Nothing found."),
    )
    started = await client.post(
        f"/api/v1/agents/{theirs['id']}/runs", json={"input": "Hotel cap?"}, headers=bob
    )
    run = await wait_for(client, bob, started.json()["id"])
    result = next(e for e in await events_of(client, bob, run["id"]) if e["type"] == "tool_result")[
        "data"
    ]
    assert "180 euros" not in result["output"] and run["citations"] == []
    assert len((await client.get(base, headers=alice)).json()["files"]) == 1


# ── export ───────────────────────────────────────────────────────────


async def _export(client, headers, agent_id, **params) -> zipfile.ZipFile:
    reply = await client.get(f"/api/v1/agents/{agent_id}/export", params=params, headers=headers)
    assert reply.status_code == 200, reply.text
    assert reply.headers["content-type"] == "application/zip"
    return zipfile.ZipFile(io.BytesIO(reply.content))


async def test_export_is_the_stored_version_and_contains_no_secrets(client, alice, model):
    agent = await create_agent(client, alice, model, _doc_spec())
    await client.put(
        f"/api/v1/agents/{agent['id']}/secrets/AGENT_WEBHOOK_URL",
        json={"value": "https://hooks.example/secret-xyz"},
        headers=alice,
    )
    await _upload(client, alice, agent["id"], "policy.txt", POLICY)

    archive = await _export(client, alice, agent["id"])
    names = archive.namelist()
    assert all(name.startswith("helper/") for name in names)
    files = {name.removeprefix("helper/"): archive.read(name).decode("utf-8") for name in names}
    for required in (
        "README.md",
        "pyproject.toml",
        ".env.example",
        "Dockerfile",
        "requirements.txt",
        "constraints.txt",
        "agent.manifest.json",
        "validation-report.json",
        "tests/test_agent.py",
        "src/helper/agent.spec.json",
        "src/helper/runtime/runner.py",
    ):
        assert required in files, required
    assert verify_manifest(files) == []
    assert json.loads(files["src/helper/agent.spec.json"]) == agent["current_version"]["spec"]
    blob = "\n".join(files.values())
    assert "secret-xyz" not in blob and model.base_url not in blob
    assert "AGENT_LLM_API_KEY=\n" in files[".env.example"]
    assert not any(name.startswith("helper/knowledge/") for name in names)  # private by default

    first = await client.get(f"/api/v1/agents/{agent['id']}/export", headers=alice)
    again = await client.get(f"/api/v1/agents/{agent['id']}/export", headers=alice)
    assert again.content == first.content  # reproducible archive
    assert again.headers["x-agent-spec-hash"] == agent["current_version"]["spec_hash"]
    assert 'filename="helper-v1.zip"' in again.headers["content-disposition"]

    with_docs = await _export(client, alice, agent["id"], include_knowledge="true")
    index = json.loads(with_docs.read("helper/knowledge/index.json"))
    assert any("180 euros" in chunk["text"] for chunk in index["chunks"])


async def test_export_of_an_older_version(client, alice):
    agent = await create_agent(client, alice)
    await client.patch(
        f"/api/v1/agents/{agent['id']}", json={"spec": base_spec(instructions="v2")}, headers=alice
    )
    old = await _export(client, alice, agent["id"], version=1)
    assert json.loads(old.read("helper/src/helper/agent.spec.json"))["instructions"] == "Be brief."
    new = await _export(client, alice, agent["id"])
    assert json.loads(new.read("helper/src/helper/agent.spec.json"))["instructions"] == "v2"
    missing = await client.get(f"/api/v1/agents/{agent['id']}/export?version=9", headers=alice)
    assert missing.status_code == 404


async def test_exported_project_passes_its_own_tests_outside_the_platform(client, alice, tmp_path):
    agent = await create_agent(client, alice, spec=_doc_spec())
    archive = await _export(client, alice, agent["id"])
    archive.extractall(tmp_path)
    done = subprocess.run(  # noqa: ASYNC221 — a test, blocking is fine
        [sys.executable, "-I", "-m", "unittest", "discover", "-s", "tests"],
        cwd=tmp_path / "helper",
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert done.returncode == 0, done.stderr[-2000:]
    assert "OK" in done.stderr


# ── publishing ───────────────────────────────────────────────────────


async def test_publish_gives_an_endpoint_and_key_that_run_the_agent(
    client, supervisor, alice, model
):
    agent = await create_agent(client, alice, model)
    assert (await client.get(f"/api/v1/agents/{agent['id']}/publish", headers=alice)).json()[
        "published"
    ] is False
    published = (await client.post(f"/api/v1/agents/{agent['id']}/publish", headers=alice)).json()
    key = published["api_key"]
    assert key.startswith("agk_") and published["key_hint"] == key[-4:]
    assert published["endpoint"] == f"http://testserver/api/v1/published/{agent['id']}/runs"
    status = (await client.get(f"/api/v1/agents/{agent['id']}/publish", headers=alice)).json()
    assert status["published"] is True and status["api_key"] is None  # shown once

    model.script(text_reply("Hello, API caller."))
    caller = {"Authorization": f"Bearer {key}"}
    started = await client.post(published["endpoint"], json={"input": "hi"}, headers=caller)
    assert started.status_code == 202, started.text
    run_id = started.json()["id"]
    polled: dict[str, Any] = {}
    for _ in range(300):
        polled = (await client.get(f"{published['endpoint']}/{run_id}", headers=caller)).json()
        if polled["status"] in ("succeeded", "failed"):
            break
        await asyncio.sleep(0.1)
    assert polled["status"] == "succeeded" and polled["output"] == "Hello, API caller."
    # The owner sees it in their activity as an API run.
    mine = (await client.get(f"/api/v1/runs/{run_id}", headers=alice)).json()
    assert mine["kind"] == "api"


async def test_publish_key_grants_nothing_else(client, supervisor, alice, bob, model):
    agent = await create_agent(client, alice, model)
    other = await create_agent(client, alice, model)
    key = (await client.post(f"/api/v1/agents/{agent['id']}/publish", headers=alice)).json()[
        "api_key"
    ]
    caller = {"Authorization": f"Bearer {key}"}
    endpoint = f"/api/v1/published/{agent['id']}/runs"
    for headers in ({}, {"Authorization": "Bearer agk_wrong"}, bob):
        assert (
            await client.post(endpoint, json={"input": "hi"}, headers=headers)
        ).status_code == 401
    # The key is not a user session and does not work for another agent.
    assert (await client.get("/api/v1/agents", headers=caller)).status_code == 401
    wrong_agent = await client.post(
        f"/api/v1/published/{other['id']}/runs", json={"input": "x"}, headers=caller
    )
    assert wrong_agent.status_code == 401
    unknown = await client.post(
        "/api/v1/published/no-such-agent/runs", json={"input": "x"}, headers=caller
    )
    assert unknown.status_code == 401
    # Runs the owner started in the app are not readable with the key.
    private = (
        await client.post(
            f"/api/v1/agents/{agent['id']}/runs",
            json={"input": "private [[notools]]"},
            headers=alice,
        )
    ).json()
    assert (await client.get(f"{endpoint}/{private['id']}", headers=caller)).status_code == 404
    await wait_for(client, alice, private["id"])

    rotated = (await client.post(f"/api/v1/agents/{agent['id']}/publish", headers=alice)).json()[
        "api_key"
    ]
    assert rotated != key
    assert (await client.post(endpoint, json={"input": "hi"}, headers=caller)).status_code == 401
    unpublished = await client.delete(f"/api/v1/agents/{agent['id']}/publish", headers=alice)
    assert unpublished.json()["published"] is False
    gone = await client.post(
        endpoint, json={"input": "hi"}, headers={"Authorization": f"Bearer {rotated}"}
    )
    assert gone.status_code == 401
