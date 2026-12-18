"""Export formats, publication pinning and the export/deployment target matrix."""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import subprocess
import sys
import zipfile
from typing import Any

from agent_generator.testing.scripted_model import text_reply

from app.services import export_formats

from .conftest import base_spec, create_agent, wait_for, with_tools

SECRET_VALUE = "https://hooks.example/secret-value-9f3c"


async def _get(client, headers, agent_id, **params: Any):
    return await client.get(f"/api/v1/agents/{agent_id}/export", params=params, headers=headers)


async def _agent_with_secret(client, headers, model=None) -> dict[str, Any]:
    spec = with_tools(base_spec(), "send_webhook")
    spec["permissions"] = {"network": True, "external_write": True}
    agent = await create_agent(client, headers, model, spec)
    reply = await client.put(
        f"/api/v1/agents/{agent['id']}/secrets/AGENT_WEBHOOK_URL",
        json={"value": SECRET_VALUE},
        headers=headers,
    )
    assert reply.status_code in (200, 204), reply.text
    return agent


def _crewai_spec(**runtime: Any) -> dict[str, Any]:
    spec = base_spec(framework="crewai")
    if runtime:
        spec["runtime"] = runtime
    return spec


# ── formats ──────────────────────────────────────────────────────────


async def test_formats_say_what_each_version_can_be_exported_as(client, alice):
    agent = await create_agent(client, alice)
    reply = await client.get(f"/api/v1/agents/{agent['id']}/export/formats", headers=alice)
    assert reply.status_code == 200, reply.text
    formats = {f["id"]: f for f in reply.json()}
    assert list(formats) == ["zip", "vscode", "colab", "hf_space"]
    for fmt in ("zip", "vscode", "colab"):
        assert formats[fmt]["available"] is True and formats[fmt]["reason"] is None
    assert formats["zip"]["filename"] == "helper-v1.zip"
    assert formats["vscode"]["filename"] == "helper-v1-vscode.zip"
    assert formats["colab"]["filename"] == "helper-v1.ipynb"
    assert formats["colab"]["media_type"] == "application/x-ipynb+json"
    # The runnable project is a command-line program: no HTTP server for a Space.
    assert formats["hf_space"]["available"] is False
    assert "command-line" in formats["hf_space"]["reason"]

    yaml_agent = await create_agent(client, alice, spec=base_spec(framework="watsonx_orchestrate"))
    yaml_formats = {
        f["id"]: f
        for f in (
            await client.get(f"/api/v1/agents/{yaml_agent['id']}/export/formats", headers=alice)
        ).json()
    }
    assert yaml_formats["colab"]["available"] is False
    assert "definition" in yaml_formats["colab"]["reason"]
    assert yaml_formats["hf_space"]["available"] is False


async def test_default_export_is_unchanged_and_format_zip_is_the_same_bytes(client, alice):
    agent = await create_agent(client, alice)
    default = await _get(client, alice, agent["id"])
    explicit = await _get(client, alice, agent["id"], format="zip")
    assert default.status_code == explicit.status_code == 200
    assert default.content == explicit.content
    assert default.headers["content-type"] == "application/zip"


async def test_vscode_workspace_is_deterministic_and_adds_only_workspace_files(client, alice):
    agent = await _agent_with_secret(client, alice)
    first = await _get(client, alice, agent["id"], format="vscode")
    again = await _get(client, alice, agent["id"], format="vscode")
    assert first.status_code == 200, first.text
    assert first.content == again.content  # byte-identical
    assert first.headers["x-agent-spec-hash"] == agent["current_version"]["spec_hash"]
    assert 'filename="helper-v1-vscode.zip"' in first.headers["content-disposition"]

    vscode = zipfile.ZipFile(io.BytesIO(first.content))
    plain = zipfile.ZipFile(io.BytesIO((await _get(client, alice, agent["id"])).content))
    added = set(vscode.namelist()) - set(plain.namelist())
    assert added == {
        "helper/.vscode/settings.json",
        "helper/.vscode/launch.json",
        "helper/.vscode/tasks.json",
        "helper/.vscode/extensions.json",
        "helper/helper.code-workspace",
    }
    for name in plain.namelist():  # the project itself is untouched
        assert vscode.read(name) == plain.read(name)
    assert all(info.date_time == export_formats.ZIP_EPOCH for info in vscode.infolist())

    launch = json.loads(vscode.read("helper/.vscode/launch.json"))
    assert {c["module"] for c in launch["configurations"]} == {"helper"}
    assert [c["args"][0] for c in launch["configurations"]] == ["run", "chat", "info"]
    tasks = {t["label"]: t for t in json.loads(vscode.read("helper/.vscode/tasks.json"))["tasks"]}
    assert tasks["Run tests"]["args"] == ["-m", "unittest", "discover", "-s", "tests", "-v"]
    assert tasks["Docker: build image"]["args"] == ["build", "-t", "helper:v1", "."]
    workspace = json.loads(vscode.read("helper/helper.code-workspace"))
    assert workspace["folders"] == [{"path": "."}]
    blob = b"".join(vscode.read(n) for n in vscode.namelist())
    assert SECRET_VALUE.encode() not in blob


async def test_vscode_workspace_for_an_export_only_project(client, alice):
    agent = await create_agent(client, alice, spec=_crewai_spec())
    reply = await _get(client, alice, agent["id"], format="vscode")
    assert reply.status_code == 200, reply.text
    archive = zipfile.ZipFile(io.BytesIO(reply.content))
    launch = json.loads(archive.read("helper/.vscode/launch.json"))
    assert launch["configurations"][0]["program"] == "${workspaceFolder}/src/helper/main.py"
    tasks = [t["label"] for t in json.loads(archive.read("helper/.vscode/tasks.json"))["tasks"]]
    assert "Install requirements" in tasks and "Run tests" not in tasks  # it has no tests


def _notebook_files(notebook: dict[str, Any]) -> dict[str, str]:
    """What the notebook's ``%%writefile`` cells write (IPython appends a final newline)."""
    files: dict[str, str] = {}
    for cell in notebook["cells"]:
        source = "".join(cell["source"])
        if cell["cell_type"] == "code" and source.startswith("%%writefile "):
            first, _, body = source.partition("\n")
            files[first.removeprefix("%%writefile ")] = body
    return files


async def test_colab_notebook_writes_the_exact_project_and_is_deterministic(client, alice):
    agent = await _agent_with_secret(client, alice)
    first = await _get(client, alice, agent["id"], format="colab")
    again = await _get(client, alice, agent["id"], format="colab")
    assert first.status_code == 200, first.text
    assert first.content == again.content
    assert first.headers["content-type"].startswith("application/x-ipynb+json")
    assert first.headers["x-agent-spec-hash"] == agent["current_version"]["spec_hash"]
    assert 'filename="helper-v1.ipynb"' in first.headers["content-disposition"]
    assert SECRET_VALUE not in first.text

    notebook = json.loads(first.content)
    assert notebook["nbformat"] == 4 and notebook["metadata"]["kernelspec"]["name"] == "python3"
    stored = {
        f["path"]: (
            await client.get(
                f"/api/v1/agents/{agent['id']}/files/content",
                params={"path": f["path"]},
                headers=alice,
            )
        ).json()["content"]
        for f in (await client.get(f"/api/v1/agents/{agent['id']}/files", headers=alice)).json()
    }
    written = _notebook_files(notebook)
    assert set(written) == {f"helper/{path}" for path in stored}
    for path, content in stored.items():
        assert written[f"helper/{path}"] == content
    sources = ["".join(c["source"]) for c in notebook["cells"]]
    assert "!cd helper && pip install -q -c constraints.txt .\n" in sources
    assert "!cd helper && python -m unittest discover -s tests -v\n" in sources
    assert any("AGENT_WEBHOOK_URL" in s for s in sources)  # the secret's name, never its value


async def test_project_written_by_the_notebook_passes_its_own_tests(client, alice, tmp_path):
    """Replays the notebook's %%writefile cells (an emulation of IPython's cell magic,
    which writes the cell body) and runs the project's tests, as the notebook would."""
    agent = await create_agent(client, alice)
    notebook = json.loads((await _get(client, alice, agent["id"], format="colab")).content)
    for path, body in _notebook_files(notebook).items():
        target = tmp_path / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(body if body.endswith("\n") else body + "\n", encoding="utf-8")
    done = subprocess.run(  # noqa: ASYNC221 — a test, blocking is fine
        [sys.executable, "-I", "-m", "unittest", "discover", "-s", "tests"],
        cwd=tmp_path / "helper",
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert done.returncode == 0, done.stderr[-2000:]


async def test_colab_limits_and_unsupported_combinations(client, alice, monkeypatch):
    agent = await create_agent(client, alice)
    with_docs = await _get(client, alice, agent["id"], format="colab", include_knowledge="true")
    assert with_docs.status_code == 422
    assert with_docs.json()["error"]["code"] == "format_not_supported"

    monkeypatch.setattr(export_formats, "MAX_NOTEBOOK_BYTES", 2048)
    too_big = await _get(client, alice, agent["id"], format="colab")
    assert too_big.status_code == 413
    assert too_big.json()["error"]["code"] == "export_too_large"
    formats = {
        f["id"]: f
        for f in (
            await client.get(f"/api/v1/agents/{agent['id']}/export/formats", headers=alice)
        ).json()
    }
    assert formats["colab"]["available"] is False and "limit" in formats["colab"]["reason"]

    yaml_agent = await create_agent(client, alice, spec=base_spec(framework="watsonx_orchestrate"))
    reply = await _get(client, alice, yaml_agent["id"], format="colab")
    assert reply.status_code == 422
    assert reply.json()["error"]["code"] == "format_not_supported"


async def test_hf_space_needs_an_http_server(client, alice):
    runnable = await create_agent(client, alice)
    reply = await _get(client, alice, runnable["id"], format="hf_space")
    assert reply.status_code == 422
    error = reply.json()["error"]
    assert error["code"] == "no_http_server" and "app_port" in error["message"]

    crewai = await create_agent(client, alice, spec=_crewai_spec(mcp_wrapper=True))
    reply = await _get(client, alice, crewai["id"], format="hf_space")
    assert reply.status_code == 422 and "Dockerfile" in reply.json()["error"]["message"]


def test_hf_space_bundle_from_a_project_that_serves_http():
    """Unit test of the bundle builder with a synthetic project (test input, not product data)."""
    project = export_formats.StoredProject(
        root="web-agent",
        number=3,
        spec_hash="sha256:" + "0" * 64,
        framework="langgraph",
        runnable=True,
        files={
            "Dockerfile": 'FROM python:3.12-slim\nEXPOSE 7860\nCMD ["python", "-m", "web"]\n',
            "README.md": "# web-agent\n\nServes HTTP.\n",
        },
    )
    assert export_formats.http_port(project) == (7860, None)
    readme = export_formats.hf_space_readme(project, 7860, "apache-2.0")
    assert readme.startswith(
        '---\ntitle: "web-agent"\nsdk: docker\napp_port: 7860\nlicense: apache-2.0\n---\n\n'
    )
    assert readme.endswith("# web-agent\n\nServes HTTP.\n")
    assert "license" not in export_formats.hf_space_readme(project, 7860, None)
    assert export_formats.availability(project)["hf_space"] is None


async def test_export_parameters_are_validated(client, alice):
    agent = await create_agent(client, alice)
    bogus = await _get(client, alice, agent["id"], format="docker")
    assert bogus.status_code == 422 and bogus.json()["error"]["code"] == "validation_failed"
    bad_license = await _get(client, alice, agent["id"], format="hf_space", license="MIT; rm")
    assert bad_license.status_code == 422
    license_on_zip = await _get(client, alice, agent["id"], format="zip", license="mit")
    assert license_on_zip.status_code == 422
    assert license_on_zip.json()["error"]["code"] == "format_not_supported"
    missing = await _get(client, alice, agent["id"], format="vscode", version=7)
    assert missing.status_code == 404


async def test_exports_of_another_users_agent_are_not_found(client, alice, bob):
    agent = await create_agent(client, alice)
    base = f"/api/v1/agents/{agent['id']}"
    for path, params in (
        ("/export/formats", {}),
        ("/export", {"format": "vscode"}),
        ("/export", {"format": "colab"}),
        ("/export", {"format": "hf_space"}),
        ("/files", {}),
    ):
        reply = await client.get(base + path, params=params, headers=bob)
        assert reply.status_code == 404, (path, reply.text)
        assert reply.json()["error"]["code"] == "agent_not_found"
    assert (await client.post(f"{base}/publish", headers=bob)).status_code == 404


async def test_files_carry_their_content_hash(client, alice):
    agent = await create_agent(client, alice)
    listed = (await client.get(f"/api/v1/agents/{agent['id']}/files", headers=alice)).json()
    manifest = json.loads(
        (
            await client.get(
                f"/api/v1/agents/{agent['id']}/files/content",
                params={"path": "agent.manifest.json"},
                headers=alice,
            )
        ).json()["content"]
    )
    for entry in listed:
        content = (
            await client.get(
                f"/api/v1/agents/{agent['id']}/files/content",
                params={"path": entry["path"]},
                headers=alice,
            )
        ).json()["content"]
        expected = "sha256:" + hashlib.sha256(content.encode("utf-8")).hexdigest()
        assert entry["sha256"] == expected
        if entry["path"] in manifest["files"]:
            assert manifest["files"][entry["path"]] == expected


async def test_enabling_the_wrapper_creates_a_new_version_with_the_wrapper(client, alice):
    """What the Export center's "HTTP wrapper" action promises, checked end to end."""
    agent = await create_agent(client, alice, spec=_crewai_spec())
    updated = await client.patch(
        f"/api/v1/agents/{agent['id']}",
        json={"spec": _crewai_spec(mcp_wrapper=True), "note": "Enabled the HTTP wrapper"},
        headers=alice,
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["version"] == 2
    main = (
        await client.get(
            f"/api/v1/agents/{agent['id']}/files/content",
            params={"path": "src/helper/main.py"},
            headers=alice,
        )
    ).json()["content"]
    assert '@app.post("/invoke")' in main and "port=8080" in main
    old = (
        await client.get(
            f"/api/v1/agents/{agent['id']}/files/content",
            params={"path": "src/helper/main.py", "version": 1},
            headers=alice,
        )
    ).json()["content"]
    assert "/invoke" not in old


# ── publication pinning ──────────────────────────────────────────────


async def _call(client, endpoint: str, key: str, text: str) -> dict[str, Any]:
    caller = {"Authorization": f"Bearer {key}"}
    started = await client.post(endpoint, json={"input": text}, headers=caller)
    assert started.status_code == 202, started.text
    run_id = started.json()["id"]
    for _ in range(300):
        polled = (await client.get(f"{endpoint}/{run_id}", headers=caller)).json()
        if polled["status"] in ("succeeded", "failed"):
            return polled | {"id": run_id}
        await asyncio.sleep(0.1)
    raise AssertionError("published run did not finish")


async def test_published_calls_run_the_pinned_version(client, supervisor, alice, model):
    agent = await create_agent(client, alice, model)
    base = f"/api/v1/agents/{agent['id']}"
    published = (await client.post(f"{base}/publish", headers=alice)).json()
    assert published["version"] == 1 and published["pinned"] is True

    edited = await client.patch(
        base, json={"spec": base_spec(instructions="Version two.")}, headers=alice
    )
    assert edited.json()["version"] == 2
    status = (await client.get(f"{base}/publish", headers=alice)).json()
    assert status["version"] == 1 and status["pinned"] is True

    model.script(text_reply("Answer from the pinned version."))
    result = await _call(client, published["endpoint"], published["api_key"], "hi")
    assert result["status"] == "succeeded"
    run = (await client.get(f"/api/v1/runs/{result['id']}", headers=alice)).json()
    assert run["version"] == 1  # not the current version 2

    republished = (
        await client.post(f"{base}/publish", params={"version": 2}, headers=alice)
    ).json()
    assert republished["version"] == 2 and republished["api_key"] != published["api_key"]
    model.script(text_reply("Answer from version two."))
    result = await _call(client, published["endpoint"], republished["api_key"], "hi")
    run = (await client.get(f"/api/v1/runs/{result['id']}", headers=alice)).json()
    assert run["version"] == 2

    assert (
        await client.post(f"{base}/publish", params={"version": 9}, headers=alice)
    ).status_code == 404
    gone = (await client.delete(f"{base}/publish", headers=alice)).json()
    assert gone == {
        "published": False,
        "api_key": None,
        "key_hint": None,
        "endpoint": None,
        "published_at": None,
        "version": None,
        "pinned": False,
    }
    await wait_for(client, alice, result["id"])


async def test_an_export_only_version_cannot_be_pinned(client, alice):
    agent = await create_agent(client, alice, spec=_crewai_spec())
    reply = await client.post(f"/api/v1/agents/{agent['id']}/publish", headers=alice)
    assert reply.status_code == 409 and reply.json()["error"]["code"] == "agent_not_runnable"


# ── capabilities ─────────────────────────────────────────────────────

EVERY_TARGET = {
    "api",
    "download",
    "vscode",
    "colab",
    "github",
    "gitlab",
    "docker_registry",
    "huggingface",
    "s3",
    "azure_blob",
    "gcs",
    "watsonx_orchestrate",
    "azure_ai",
    "homepilot",
    "matrixhub",
    "mcp_wrapper",
}


async def test_every_target_is_listed_with_an_exact_reason_when_unavailable(client, set_env):
    body = (await client.get("/api/v1/capabilities")).json()
    targets = {t["id"]: t for t in body["publish_targets"]}
    assert set(targets) == EVERY_TARGET
    available = {t for t, v in targets.items() if v["available"]}
    assert available == {"api", "download", "vscode", "colab"}
    for target in EVERY_TARGET - available:
        assert targets[target]["reason"], target
    assert targets["github"]["reason"] == (
        "Publishing to GitHub is not implemented on this server; download the project and "
        "push it with git."
    )
    assert "MCP protocol" in targets["mcp_wrapper"]["reason"]
    assert "not been verified" in targets["watsonx_orchestrate"]["reason"]
    assert body["container_builds"]["available"] is False
    assert "Docker socket" in body["container_builds"]["reason"]

    frameworks = {f["id"]: f for f in body["frameworks"]}
    assert frameworks["crewai"]["artifact_modes"] == ["code_only", "yaml_only", "code_and_yaml"]
    assert all(f["artifact_mode_applied"] is False for f in frameworks.values())
    assert {k for k, f in frameworks.items() if f["mcp_wrapper"]} == {
        "crewai",
        "crewai_flow",
        "react",
    }
    assert frameworks["langgraph"]["mcp_wrapper_reason"]

    set_env(worker_mode="off")
    off = {t["id"]: t for t in (await client.get("/api/v1/capabilities")).json()["publish_targets"]}
    assert off["api"]["available"] is False and off["api"]["reason"]
