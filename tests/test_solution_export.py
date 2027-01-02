"""The model server in this suite is a loopback test double."""

import importlib
import json
import os
from dataclasses import replace
from pathlib import Path

import pytest

from agent_generator.application.runtime_project import spec_hash, verify_manifest
from agent_generator.application.solution_export import (
    READERS,
    Review,
    export_project,
    import_receipt,
    preview,
)
from agent_generator.testing.scripted_model import MODEL_ID, ScriptedModel, text_reply, tool_reply


@pytest.fixture
def paired(monkeypatch, tmp_path):
    if not os.getenv("MATRIX_FIXTURES"):
        pytest.skip("requires LM-023, LM-024 and LM-025 checkouts")
    monkeypatch.setenv("HOME", str(tmp_path))
    for name in list(os.environ):
        if name.startswith(("WATSONX_", "OPENAI_", "AGENT_LLM_", "LANGSMITH_", "LANGCHAIN_")):
            monkeypatch.delenv(name)
    roots = Path(os.environ["MATRIX_FIXTURES"])
    root = roots / "definitions"
    monkeypatch.syspath_prepend(str(root / "tools"))
    monkeypatch.syspath_prepend(str(roots / "builder/services/api"))
    from matrix_designer.support import OUTCOMES, SupportBrief, draft, reviewed_export
    from solution_manifest import load_solution

    brief = SupportBrief(
        "support-assistant", OUTCOMES, "tenant-example", "none", "support-v1", "fixture-reader", 0
    )
    example = load_solution(root / "examples/schemas/valid/solution-manifest-v1.json")
    row = draft(brief, example)
    review = {
        "design_digest": row["bundle"]["provenance"]["design_digest"],
        "solution": {
            "solution_id": "support-assistant",
            "decision": "approved",
            "ref": "fixture:support-001",
            "revision": "sha256:18bfec6295e870d71f3e73a8a8d6f27156be28c8610d075c358682f7a2d48cb1",
        },
    }
    export = reviewed_export(row, review=review)
    from app.services.support_bundle import build

    artifact = build(
        export, review=review, at="2030-01-01T00:00:00Z", signature_ref="fixture:detached-01"
    )
    binding = Review(
        "one",
        "tenant-example",
        1,
        MODEL_ID,
        **artifact.reference,
        base_commit="c" * 40,
        readers=READERS,
    )
    return artifact, {"owner": "one", "review": binding, "version": 1, "model": MODEL_ID}


def test_identity_and_version_before_archive_read():
    scope = Review("one", "tenant-example", 1, MODEL_ID, "", "", "c" * 40, READERS)
    for owner, version in (("other", 1), ("one", 2), ("one", True)):
        with pytest.raises(LookupError):
            preview(None, review=scope, owner=owner, version=version, model=MODEL_ID)


def test_deterministic_export_and_hash_drift(paired):
    artifact, binding = paired
    spec = preview(artifact, **binding)
    digest = spec_hash(spec)
    files, scope = export_project(artifact, approved_spec_hash=digest, **binding)
    assert (files, scope) == export_project(artifact, approved_spec_hash=digest, **binding)
    assert not verify_manifest(files)
    assert scope["allowed_files"] == ["src/support.py", "tests/test_support.py"]
    assert set(scope["locks"]) == {"Dockerfile", "requirements.txt", "constraints.txt"}
    assert scope["acceptance_ids"] == ["policy-citation", "ticket-summary"]
    assert scope["spec_hash"] == json.loads(files["agent.manifest.json"])["spec_hash"]
    assert "AGENT_LLM_API_KEY=" in files[".env.example"]
    assert all(not getattr(spec.permissions, key) for key in ["network", "external_write"])
    spec.permissions.external_write = True
    with pytest.raises(ValueError, match="exact specification"):
        export_project(artifact, approved_spec_hash=spec_hash(spec), **binding)
    with pytest.raises(ValueError, match="model"):
        preview(artifact, **dict(binding, model="other"))
    with pytest.raises(ValueError):
        preview(replace(artifact, archive=artifact.archive + b"x"), **binding)


@pytest.mark.parametrize(
    "bad",
    [
        {"tenant": "another"},
        {"readers": (("pdf_reader", "send_webhook"),)},
        {"readers": (("invented", "unknown"),)},
        {"base_commit": "branch"},
    ],
)
def test_no_tool_or_scope_substitution(paired, bad):
    artifact, binding = paired
    binding["review"] = replace(binding["review"], **bad)
    with pytest.raises(ValueError):
        preview(artifact, **binding)


def test_builder_receipt_and_missing_validation(paired):
    from app.services.support_bundle import check_handoff

    artifact, binding = paired
    digest = spec_hash(preview(artifact, **binding))

    def consumer(item):
        return import_receipt(item, approved_spec_hash=digest, **binding)

    def fake_validation(item):
        data = json.loads(item.manifest)
        assert all(t["request"]["mode"] == "ask" for t in data["tasks"])
        return {
            "check": "validation",
            "passed": True,
            "reference": item.reference,
            **{k: data[k] for k in ("design_id", "solution_revision", "tasks", "allowed_files")},
        }

    result = check_handoff(
        artifact, expected=artifact.reference, importer=consumer, validate=fake_validation
    )
    assert result == {"reviewable": True, "reference": artifact.reference}
    with pytest.raises(ValueError):
        check_handoff(
            artifact, expected=artifact.reference, importer=consumer, validate=lambda _: None
        )


def test_current_and_exported_runtimes_agree(paired, monkeypatch, tmp_path):
    artifact, binding = paired
    spec = preview(artifact, **binding)
    files, _ = export_project(artifact, approved_spec_hash=spec_hash(spec), **binding)
    root = tmp_path / "clean"
    for name, text in files.items():
        dest = root / name
        assert dest.resolve().is_relative_to(root)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(text, encoding="utf-8")
    monkeypatch.syspath_prepend(str(root / "src"))
    data = root / "synthetic-tenant"
    data.mkdir()
    tickets = data / "tickets.csv"
    tickets.write_text("id,state\n1,open\n2,closed\n", encoding="utf-8")

    def exercise(runtime, doc):
        knowledge = importlib.import_module(runtime + ".knowledge")
        llm = importlib.import_module(runtime + ".llm")
        runner = importlib.import_module(runtime + ".runner")
        events = importlib.import_module(runtime + ".events").ListSink()
        policy = knowledge.Segment(locator="p. 7", text="The return window is seven days.")
        index = knowledge.KnowledgeIndex(
            knowledge.chunk_segments([policy], doc_id="p2", document="policy.pdf")
        )
        with ScriptedModel() as model:
            model.script(
                tool_reply("pdf_reader", {"query": "return window"}),
                text_reply("Seven days [1]."),
                tool_reply(
                    "sql_query",
                    {
                        "table": "tickets.csv",
                        "aggregations": [
                            {"column": "id", "op": "count"},
                        ],
                    },
                ),
                text_reply("Two tickets. Policy window is seven days [1]."),
            )
            result = runner.run_agent(
                doc,
                "Summarize tickets and cite policy.",
                sink=events,
                client=llm.ChatClient(model.base_url, MODEL_ID, max_retries=1),
                knowledge=index,
                files_dir=data,
                dry_run=True,
                env={},
            )
        observed = events.of_type("tool_result")
        assert len(observed) == 2 and all(evt["ok"] for evt in observed)
        assert "seven days" in observed[0]["output"] and "2 rows matched" in observed[1]["output"]
        assert result["tool_calls"] == 2 and result["citations"][0]["locator"] == "p. 7"
        assert result["citations"][0]["cited"]
        return result["task_outputs"]

    live = exercise("agent_generator.agent_runtime", spec.model_dump(mode="json"))
    generated = exercise(
        "support_assistant.runtime", json.loads(files["src/support_assistant/agent.spec.json"])
    )
    assert live == generated and set(live) == {"policy_citation", "ticket_summary"}
    assert tickets.read_text() == "id,state\n1,open\n2,closed\n"
