"""Offline, version-bound support export. No project execution or publication."""

from __future__ import annotations

import hashlib
import io
import json
import re
import zipfile
from dataclasses import dataclass
from typing import Any

from agent_generator.agent_runtime.tools import TOOL_CATALOG
from agent_generator.application.runtime_project import (
    build_runtime_project,
    check_runnable,
    spec_hash,
    verify_manifest,
)
from agent_generator.domain.project_spec import ProjectSpec

SOLUTION = "sha256:18bfec6295e870d71f3e73a8a8d6f27156be28c8610d075c358682f7a2d48cb1"
READERS = (("pdf_reader", "knowledge_search"), ("sql_query", "query_table"))
FILES = ["src/support.py", "tests/test_support.py"]
CASES = ["policy-citation", "ticket-summary"]


@dataclass(frozen=True)
class Review:
    """Trusted operator binding, held separately from the input archive."""

    owner: str
    tenant: str
    version: int
    model: str
    manifest_digest: str
    archive_digest: str
    base_commit: str
    readers: tuple[tuple[str, str], ...]


def _digest(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def _require(ok: bool, reason: str) -> None:
    if not ok:
        raise ValueError(reason)


def _read(artifact: Any, review: Review) -> tuple[dict, dict]:
    """Accept only the independently reviewed LM-025 ZIP. Never extract members."""
    archive, manifest = artifact.archive, artifact.manifest
    _require(
        type(archive) is bytes and type(manifest) is bytes and len(archive) <= 131072,
        "archive size",
    )
    _require(
        _digest(archive) == review.archive_digest and _digest(manifest) == review.manifest_digest,
        "unreviewed bundle bytes",
    )
    with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
        _require(
            bundle.namelist() == ["design.json", "manifest.json", "review.json"],
            "unsupported files",
        )
        _require(
            all(
                i.compress_type == zipfile.ZIP_STORED and i.file_size <= 65536
                for i in bundle.infolist()
            ),
            "unsupported member",
        )
        _require(bundle.read("manifest.json") == manifest, "manifest mismatch")
        design = json.loads(bundle.read("design.json"))
        binding = json.loads(bundle.read("review.json"))["binding"]
    data = json.loads(manifest)
    _require(
        set(data)
        == {
            "schema",
            "bundle_id",
            "design_id",
            "design_digest",
            "solution_revision",
            "standards",
            "data_boundary",
            "allowed_files",
            "tasks",
            "rollback_owner",
            "rollback",
            "cost_ceiling",
        },
        "unsupported manifest fields",
    )
    _require(
        data["schema"] == "matrix.support.bundle/v1" and design["state"] == "reviewed",
        "unsupported support profile",
    )
    solution = design["manifest"]
    body = {k: v for k, v in solution.items() if k != "approval"}
    revision = _digest(
        json.dumps(
            body, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":")
        ).encode()
    )
    _require(revision == data["solution_revision"] == SOLUTION, "unsupported solution revision")
    _require(
        solution["approval"] == {"revision": revision, "ref": "fixture:support-001"}
        and binding
        == {
            "design_digest": data["design_digest"],
            "solution": {
                **solution["approval"],
                "solution_id": solution["solution_id"],
                "decision": "approved",
            },
        },
        "missing design or solution review",
    )
    _require(
        data["design_digest"] == design["bundle"]["provenance"]["design_digest"]
        and data["design_id"] == design["bundle"]["design_id"],
        "design binding",
    )
    _require(
        data["data_boundary"] == solution["data_boundary"]
        and data["data_boundary"]["tenant_id"] == review.tenant
        and data["standards"] == solution["pack"]
        and data["allowed_files"] == FILES
        and type(data["cost_ceiling"]) is int
        and data["cost_ceiling"] == 0,
        "boundary, files or standards changed",
    )
    _require([t["acceptance_id"] for t in data["tasks"]] == CASES, "acceptance coverage")
    for index, task in enumerate(data["tasks"]):
        req = task["request"]
        expected_test = "tests/test_support.py::test_" + CASES[index].replace("-", "_")
        _require(
            task["tool_id"] == READERS[index][0]
            and task["test"] == expected_test
            and req["task_id"] == f"batch-{index + 1:02d}"
            and req["mode"] == "ask"
            and req["allowed_files"] == FILES
            and not req["prompt"]
            and req["validation_commands"] == ["python -m pytest -q " + expected_test]
            and task["depends_on"] == (["batch-01"] if index else []),
            "changed task scope",
        )
    return data, solution


def preview(artifact: Any, *, review: Review, owner: str, version: int, model: str) -> ProjectSpec:
    if (
        not owner
        or owner != review.owner
        or type(version) is not int
        or type(review.version) is not int
        or version < 1
        or version != review.version
    ):
        raise LookupError("version not found")
    _require(
        model == review.model and bool(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._/-]{0,95}", model)),
        "model requires new review",
    )
    _require(
        review.readers == READERS and bool(re.fullmatch("[a-f0-9]{40}", review.base_commit)),
        "unapproved catalog mapping or base",
    )
    data, solution = _read(artifact, review)
    tools, agents, tasks = [], [], []
    for i, (tool_id, template) in enumerate(READERS):
        definition = TOOL_CATALOG.get(template)
        _require(
            definition is not None
            and not definition.network
            and not definition.writes
            and not definition.requires_approval,
            "unsupported tool permissions",
        )
        case = solution["acceptance_cases"][i]
        task_id = case["id"].replace("-", "_")
        tools.append({"id": tool_id, "template": template})
        agents.append(
            {"id": task_id, "role": case["id"], "goal": case["expect"], "tools": [tool_id]}
        )
        tasks.append(
            {
                "id": task_id,
                "agent_id": task_id,
                "description": case["expect"],
                "expected_output": case["expect"],
                "depends_on": ["policy_citation"] if i else [],
            }
        )
    spec = ProjectSpec.model_validate(
        {
            "name": solution["solution_id"],
            "description": "Review policy citations and ticket counts.",
            "framework": "langgraph",
            "llm": {"provider": "openai", "model": model, "max_tokens": 256},
            "knowledge": {"enabled": True},
            "memory": {"conversation": False},
            "permissions": {"network": False, "external_write": False, "require_approval": []},
            "metadata": {
                "agent_version": str(version),
                "solution_revision": SOLUTION,
                "design_id": data["design_id"],
                "bundle_digest": review.manifest_digest,
                "acceptance_ids": ",".join(CASES),
                "tool_releases": json.dumps(
                    solution["tools"], sort_keys=True, separators=(",", ":")
                ),
            },
            "limits": {"max_steps": 3, "max_tool_calls": 2, "timeout_seconds": 30},
            "tools": tools,
            "agents": agents,
            "tasks": tasks,
        }
    )
    _require(not check_runnable(spec)[0], "runtime rejected specification")
    return spec


def export_project(
    artifact: Any, *, review: Review, owner: str, version: int, model: str, approved_spec_hash: str
) -> tuple[dict[str, str], dict]:
    spec = preview(artifact, review=review, owner=owner, version=version, model=model)
    _require(spec_hash(spec) == approved_spec_hash, "review this exact specification before export")
    project = build_runtime_project(spec)
    files = {f.path: f.content for f in project.files}
    _require(project.valid and not verify_manifest(files), "export integrity")
    info = project.manifest
    scope = {
        "base_commit": review.base_commit,
        "version": version,
        "spec_hash": approved_spec_hash,
        "archive_digest": review.archive_digest,
        "manifest_digest": review.manifest_digest,
        "solution_revision": SOLUTION,
        "allowed_files": FILES.copy(),
        "acceptance_ids": CASES.copy(),
        "environment_names": info["required_env"] + info["optional_env"] + info["tool_secrets"],
        "locks": {
            name: _digest(files[name].encode())
            for name in ("requirements.txt", "constraints.txt", "Dockerfile")
        },
    }
    return files, scope


def import_receipt(
    artifact: Any, *, review: Review, owner: str, version: int, model: str, approved_spec_hash: str
) -> dict:
    _, scope = export_project(
        artifact,
        review=review,
        owner=owner,
        version=version,
        model=model,
        approved_spec_hash=approved_spec_hash,
    )
    data = json.loads(artifact.manifest)
    return {
        "check": "import",
        "passed": True,
        "reference": {
            "archive_digest": scope["archive_digest"],
            "manifest_digest": scope["manifest_digest"],
        },
        **{k: data[k] for k in ("design_id", "solution_revision", "tasks", "allowed_files")},
    }
