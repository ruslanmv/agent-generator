"""Test Lab: saved cases, real runs of them, evaluation, suggestions, dry runs.

Unit tests at the top exercise the pure evaluator with hand-built run snapshots (no model,
no process). The API tests below use the real queue, supervisor and worker processes; the
model is the scripted TEST DOUBLE.
"""

from __future__ import annotations

import re
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any, ClassVar

import pytest
from agent_generator.testing.scripted_model import MODEL_ID, text_reply, tool_reply
from pydantic import ValidationError

from app.services import regex_probe, test_lab
from app.services.test_lab import RunSnapshot

from .conftest import base_spec, create_agent, events_of, wait_for, with_tools

# ── evaluator (pure) ─────────────────────────────────────────────────


def in_process_search(pattern: str, text: str, *, ignore_case: bool = False):
    """TEST DOUBLE for regex_probe.search: same contract, no child process."""
    match = re.search(pattern, text, re.IGNORECASE if ignore_case else 0)
    return (match.start(), match.end()) if match else None


def _assertions(*items: dict[str, Any]) -> list[Any]:
    return test_lab.ASSERTIONS.validate_python(list(items))


def _snapshot(**overrides: Any) -> RunSnapshot:
    values: dict[str, Any] = {
        "status": "succeeded",
        "output": "Employees get 25 days of paid leave per year [1].",
        "duration_ms": 1200,
        "usage": {
            "total_tokens": 340,
            "prompt_tokens": 300,
            "completion_tokens": 40,
            "measured": True,
        },
        "citations": [
            {
                "n": 1,
                "kind": "document",
                "title": "handbook.md",
                "locator": "lines 1-3",
                "cited": True,
            },
            {
                "n": 2,
                "kind": "document",
                "title": "old-policy.pdf",
                "locator": "p. 2",
                "cited": False,
            },
        ],
        "events": [
            ("tool_call", {"call_id": "c1", "tool": "knowledge_search", "arguments": {}}),
            (
                "tool_result",
                {"call_id": "c1", "tool": "knowledge_search", "ok": True, "outcome": "ok"},
            ),
        ],
    }
    values.update(overrides)
    return RunSnapshot(**values)


def _evaluate(snapshot: RunSnapshot, *items: dict[str, Any]) -> list[test_lab.Verdict]:
    return test_lab.evaluate(_assertions(*items), snapshot, in_process_search)


def test_output_assertions_quote_the_evidence():
    found, absent, case = _evaluate(
        _snapshot(),
        {"type": "output_contains", "value": "25 DAYS"},
        {"type": "output_not_contains", "value": "unlimited"},
        {"type": "output_contains", "value": "25 DAYS", "case_sensitive": True},
    )
    assert found.passed and "“Employees get 25 days of paid leave" in found.evidence
    assert absent.passed and absent.evidence.startswith("Not found in the output")
    assert not case.passed


def test_output_assertions_fail_when_there_is_no_output():
    (contains, regex) = _evaluate(
        _snapshot(status="failed", output=None),
        {"type": "output_contains", "value": "x"},
        {"type": "output_matches_regex", "pattern": "x"},
    )
    assert not contains.passed and "no output (status: failed)" in contains.evidence
    assert not regex.passed


def test_regex_reports_the_matched_span():
    (verdict,) = _evaluate(_snapshot(), {"type": "output_matches_regex", "pattern": r"\d+ days"})
    assert verdict.passed and verdict.measured == "25 days"
    assert "at character 14" in verdict.evidence


def test_status_duration_and_tokens_use_measured_values():
    status, fast, slow, tokens = _evaluate(
        _snapshot(),
        {"type": "status_is", "status": "succeeded"},
        {"type": "max_duration_ms", "value": 2000},
        {"type": "max_duration_ms", "value": 1000},
        {"type": "max_total_tokens", "value": 340},
    )
    assert status.passed and status.measured == "succeeded"
    assert fast.passed and fast.measured == "1200"
    assert not slow.passed and slow.evidence == "Took 1,200 ms."
    assert tokens.passed and tokens.measured == "340"


def test_unmeasured_usage_and_duration_fail_as_not_measured():
    tokens, duration = _evaluate(
        _snapshot(usage={"total_tokens": None, "measured": False}, duration_ms=None),
        {"type": "max_total_tokens", "value": 10_000},
        {"type": "max_duration_ms", "value": 10_000},
    )
    assert not tokens.passed and tokens.evidence.startswith("Not measured")
    assert not duration.passed and duration.evidence.startswith("Not measured")
    (missing,) = _evaluate(_snapshot(usage=None), {"type": "max_total_tokens", "value": 1})
    assert not missing.passed and missing.measured is None


def test_citations_must_be_cited_in_the_output_not_just_retrieved():
    any_, doc, retrieved_only, other = _evaluate(
        _snapshot(),
        {"type": "cites_any"},
        {"type": "cites_document", "filename": "Handbook.MD"},
        {"type": "cites_document", "filename": "old-policy.pdf"},
        {"type": "cites_document", "filename": "missing.txt"},
    )
    assert any_.passed and "[1] handbook.md · lines 1-3" in any_.evidence
    assert doc.passed
    assert not retrieved_only.passed and "retrieved but is not cited" in retrieved_only.evidence
    assert not other.passed and "handbook.md" in other.evidence
    (none,) = _evaluate(_snapshot(citations=[]), {"type": "cites_any"})
    assert not none.passed


def test_tool_and_approval_assertions_read_the_events():
    events = [
        ("tool_call", {"call_id": "c1", "tool": "escalate", "arguments": {}}),
        ("approval_request", {"approval_id": "a1", "tool": "escalate"}),
        ("approval_decision", {"approval_id": "a1", "approved": False}),
        ("tool_result", {"call_id": "c1", "tool": "escalate", "ok": False, "outcome": "denied"}),
    ]
    used, not_used, other, approvals = _evaluate(
        _snapshot(events=events),
        {"type": "tool_used", "tool": "escalate"},
        {"type": "tool_not_used", "tool": "escalate"},
        {"type": "tool_used", "tool": "calculator"},
        {"type": "no_approval_requested"},
    )
    assert used.passed and used.evidence == "Called once (denied)."
    assert not not_used.passed
    assert not other.passed and other.evidence == "Not called. Tools called: escalate."
    assert not approvals.passed and "escalate (declined)" in approvals.evidence
    (quiet,) = _evaluate(_snapshot(events=[]), {"type": "no_approval_requested"})
    assert quiet.passed


@pytest.mark.parametrize(
    "item",
    [
        {"type": "output_matches_regex", "pattern": "(unclosed"},
        {"type": "output_matches_regex", "pattern": "a" * 201},
        {"type": "output_contains", "value": ""},
        {"type": "max_duration_ms", "value": 0},
        {"type": "status_is", "status": "running"},
        {"type": "tool_used", "tool": "bad tool name"},
        {"type": "no_such_assertion"},
        {"type": "cites_any", "unexpected": True},
    ],
)
def test_invalid_assertions_are_rejected(item):
    with pytest.raises(ValidationError):
        test_lab.ASSERTIONS.validate_python([item])


# ── regular expressions run with a deadline ──────────────────────────


def test_regex_probe_matches_in_a_child_process():
    assert regex_probe.search(r"(\d+) days", "get 25 days") == (4, 11)
    assert regex_probe.search("DAYS", "get 25 days", ignore_case=True) == (7, 11)
    assert regex_probe.search("weeks", "get 25 days") is None


def test_catastrophic_pattern_times_out_instead_of_freezing_the_server():
    with pytest.raises(regex_probe.RegexTimeout):
        regex_probe.search(r"(a+)+$", "a" * 40 + "!", timeout=1.0)
    verdict = test_lab.evaluate(
        _assertions({"type": "output_matches_regex", "pattern": r"(a+)+$"}),
        _snapshot(output="a" * 40 + "!"),
        lambda p, t, ignore_case=False: regex_probe.search(
            p, t, ignore_case=ignore_case, timeout=1.0
        ),
    )[0]
    assert not verdict.passed and "took too long" in verdict.evidence


# ── suggestions (pure) ───────────────────────────────────────────────


def test_suggestions_come_from_the_template_and_task_expected_outputs():
    from agent_generator.starter_templates import get_template, instantiate

    template = get_template("document-assistant")
    spec = instantiate("document-assistant", model=MODEL_ID).model_dump(mode="json")
    items = test_lab.suggest(spec, template)
    examples = [i for i in items if i["key"].startswith("template:")]
    assert [i["input"] for i in examples] == template["example_inputs"]
    assert examples[0]["assertions"] == [
        {"type": "status_is", "status": "succeeded"},
        {"type": "cites_any"},
    ]
    assert "Acceptance criteria:" in examples[0]["notes"]
    tasks = [i for i in items if i["key"].startswith("task:")]
    assert tasks and tasks[0]["input"] is None
    assert "should produce" in tasks[0]["notes"]
    # Deterministic: same spec, same suggestions.
    assert test_lab.suggest(spec, template) == items
    # Every suggestion validates as a real case definition.
    for item in items:
        test_lab.ASSERTIONS.validate_python(item["assertions"])


# ── API ──────────────────────────────────────────────────────────────

CASE = {
    "name": "Says hello",
    "input": "Say hello [[notools]]",
    "assertions": [
        {"type": "status_is", "status": "succeeded"},
        {"type": "output_contains", "value": "hello"},
        {"type": "max_total_tokens", "value": 100000},
    ],
    "notes": "Should be friendly.",
}


async def _case(client, headers, agent_id: str, body: dict[str, Any] | None = None) -> dict:
    reply = await client.post(
        f"/api/v1/agents/{agent_id}/test-cases", json=body or CASE, headers=headers
    )
    assert reply.status_code == 201, reply.text
    return reply.json()


async def test_cases_are_saved_listed_updated_and_deleted(client, alice, model):
    agent = await create_agent(client, alice, model)
    base = f"/api/v1/agents/{agent['id']}/test-cases"
    case = await _case(client, alice, agent["id"])
    assert case["name"] == "Says hello" and case["source"] == "manual"
    assert case["assertions"][1] == {
        "type": "output_contains",
        "value": "hello",
        "case_sensitive": False,
    }
    assert case["last_run_id"] is None and case["last_result"] is None

    listed = (await client.get(base, headers=alice)).json()
    assert [c["id"] for c in listed] == [case["id"]]
    patched = await client.patch(
        f"{base}/{case['id']}", json={"name": "Greets", "notes": None}, headers=alice
    )
    assert patched.status_code == 200
    assert patched.json()["name"] == "Greets" and patched.json()["notes"] is None
    assert (await client.delete(f"{base}/{case['id']}", headers=alice)).status_code == 204
    assert (await client.get(f"{base}/{case['id']}", headers=alice)).status_code == 404


async def test_case_definitions_are_validated(client, alice, model):
    agent = await create_agent(client, alice, model)
    base = f"/api/v1/agents/{agent['id']}/test-cases"
    bad_regex = {**CASE, "assertions": [{"type": "output_matches_regex", "pattern": "(x"}]}
    reply = await client.post(base, json=bad_regex, headers=alice)
    assert reply.status_code == 422 and reply.json()["error"]["code"] == "validation_failed"
    empty = await client.post(base, json={**CASE, "assertions": []}, headers=alice)
    assert empty.status_code == 422
    too_many = {**CASE, "assertions": [{"type": "cites_any"}] * 21}
    assert (await client.post(base, json=too_many, headers=alice)).status_code == 422
    unknown_tool = {**CASE, "assertions": [{"type": "tool_used", "tool": "shell"}]}
    reply = await client.post(base, json=unknown_tool, headers=alice)
    assert reply.status_code == 422 and reply.json()["error"]["code"] == "unknown_tool"
    blank = await client.post(base, json={**CASE, "input": "   "}, headers=alice)
    assert blank.status_code == 422


async def test_another_users_cases_answer_404(client, alice, bob, model):
    agent = await create_agent(client, alice, model)
    case = await _case(client, alice, agent["id"])
    base = f"/api/v1/agents/{agent['id']}/test-cases"
    for method, path, body in (
        ("GET", base, None),
        ("POST", base, CASE),
        ("GET", f"{base}/suggestions", None),
        ("GET", f"{base}/{case['id']}", None),
        ("PATCH", f"{base}/{case['id']}", {"name": "mine"}),
        ("DELETE", f"{base}/{case['id']}", None),
        ("POST", f"{base}/{case['id']}/runs", {}),
        ("POST", f"{base}/{case['id']}/evaluate", {"run_id": "x"}),
    ):
        reply = await client.request(method, path, json=body, headers=bob)
        assert reply.status_code == 404, (method, path, reply.text)
    # Bob's own agent cannot reach Alice's case either.
    bobs = await create_agent(client, bob, model)
    reply = await client.get(f"/api/v1/agents/{bobs['id']}/test-cases/{case['id']}", headers=bob)
    assert reply.status_code == 404
    assert (await client.get(f"{base}/{case['id']}", headers=alice)).status_code == 200


async def test_running_a_case_creates_a_real_test_run_and_evaluates_it(
    client, supervisor, alice, model
):
    agent = await create_agent(client, alice, model)
    case = await _case(client, alice, agent["id"])
    base = f"/api/v1/agents/{agent['id']}/test-cases/{case['id']}"
    model.script(text_reply("Well hello there!"))
    started = await client.post(f"{base}/runs", json={"expected_version": 1}, headers=alice)
    assert started.status_code == 202, started.text
    run = started.json()
    assert run["kind"] == "test" and run["version"] == 1 and run["dry_run"] is False
    assert run["input"] == CASE["input"] and run["conversation_id"] is None

    early = await client.post(f"{base}/evaluate", json={"run_id": run["id"]}, headers=alice)
    if early.status_code != 200:  # the run may already be done on a fast machine
        assert early.status_code == 409 and early.json()["error"]["code"] == "run_still_active"

    await wait_for(client, alice, run["id"])
    reply = await client.post(f"{base}/evaluate", json={"run_id": run["id"]}, headers=alice)
    assert reply.status_code == 200, reply.text
    result = reply.json()
    assert result["passed"] is True and result["passed_count"] == 3
    assert result["version"] == 1 and result["run_status"] == "succeeded"
    contains = result["results"][1]
    assert contains["label"] == "Output contains “hello”"
    assert contains["evidence"] == "Found: “Well hello there!”"
    tokens = result["results"][2]
    assert int(tokens["measured"]) > 0  # as reported by the (scripted) provider

    stored = (await client.get(base, headers=alice)).json()
    assert stored["last_run_id"] == run["id"] and stored["last_result"]["passed"] is True
    # Changing what is asserted invalidates the stored verdict.
    patched = await client.patch(
        base, json={"assertions": [{"type": "output_contains", "value": "bye"}]}, headers=alice
    )
    assert patched.json()["last_result"] is None
    again = (
        await client.post(f"{base}/evaluate", json={"run_id": run["id"]}, headers=alice)
    ).json()
    assert again["passed"] is False
    assert again["results"][0]["evidence"].startswith("Not found in the output")


async def test_unmeasured_usage_fails_the_token_budget(client, supervisor, alice, model):
    agent = await create_agent(client, alice, model)
    case = await _case(client, alice, agent["id"])
    base = f"/api/v1/agents/{agent['id']}/test-cases/{case['id']}"
    model.script({"content": "hello, no usage reported", "no_usage": True})
    run = (await client.post(f"{base}/runs", json={}, headers=alice)).json()
    done = await wait_for(client, alice, run["id"])
    assert done["usage"]["measured"] is False
    result = (
        await client.post(f"{base}/evaluate", json={"run_id": run["id"]}, headers=alice)
    ).json()
    tokens = result["results"][2]
    assert tokens["passed"] is False and tokens["evidence"].startswith("Not measured")
    assert result["passed"] is False


async def test_evaluate_only_accepts_finished_runs_of_the_same_agent(
    client, supervisor, alice, model
):
    agent = await create_agent(client, alice, model)
    other = await create_agent(client, alice, model)
    case = await _case(client, alice, agent["id"])
    model.script(text_reply("hello"))
    run = await client.post(
        f"/api/v1/agents/{other['id']}/runs", json={"input": "hi [[notools]]"}, headers=alice
    )
    await wait_for(client, alice, run.json()["id"])
    reply = await client.post(
        f"/api/v1/agents/{agent['id']}/test-cases/{case['id']}/evaluate",
        json={"run_id": run.json()["id"]},
        headers=alice,
    )
    assert reply.status_code == 404 and reply.json()["error"]["code"] == "run_not_found"


async def test_suggestions_for_a_template_agent(client, alice, model):
    from app.services.test_lab import suggest  # noqa: F401 — same module the API uses

    connection = (
        await client.post(
            "/api/v1/providers",
            json={"name": "Scripted", "kind": "local", "base_url": model.base_url},
            headers=alice,
        )
    ).json()["id"]
    created = await client.post(
        "/api/v1/agents",
        json={"template_id": "document-assistant", "model": MODEL_ID, "connection_id": connection},
        headers=alice,
    )
    assert created.status_code == 201, created.text
    agent = created.json()
    base = f"/api/v1/agents/{agent['id']}/test-cases"
    items = (await client.get(f"{base}/suggestions", headers=alice)).json()
    first = items[0]
    assert first["input"] == "What does the policy say about hotel costs?"
    assert first["saved"] is False and "starter template" in first["origin"]
    await _case(
        client,
        alice,
        agent["id"],
        {
            "name": first["name"],
            "input": first["input"],
            "assertions": first["assertions"],
            "source": "suggested",
        },
    )
    again = (await client.get(f"{base}/suggestions", headers=alice)).json()
    assert again[0]["saved"] is True
    # A plain agent has no template: only task-derived suggestions, without an input.
    plain = await create_agent(client, alice, model)
    items = (
        await client.get(f"/api/v1/agents/{plain['id']}/test-cases/suggestions", headers=alice)
    ).json()
    assert [i["input"] for i in items] == [None]


async def test_deleting_the_agent_deletes_its_cases(client, alice, model):
    from sqlalchemy import func, select

    from app.db.models.test_case import TestCase
    from app.db.session import get_sessionmaker

    agent = await create_agent(client, alice, model)
    await _case(client, alice, agent["id"])
    assert (await client.delete(f"/api/v1/agents/{agent['id']}", headers=alice)).status_code == 204
    async with get_sessionmaker()() as session:
        left = (await session.execute(select(func.count()).select_from(TestCase))).scalar_one()
    assert left == 0


# ── dry run, end to end ──────────────────────────────────────────────


class _Hook(BaseHTTPRequestHandler):
    received: ClassVar[list[bytes]] = []

    def do_POST(self):
        _Hook.received.append(self.rfile.read(int(self.headers["Content-Length"])))
        self.send_response(204)
        self.end_headers()

    def log_message(self, *args):
        pass


@pytest.fixture
def webhook():
    _Hook.received = []
    server = HTTPServer(("127.0.0.1", 0), _Hook)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}/hook"
    server.shutdown()
    server.server_close()


async def test_dry_run_case_never_sends_and_never_asks_for_approval(
    client, supervisor, alice, model, webhook, set_env
):
    set_env(allow_private_tool_urls="true")  # the test webhook listens on 127.0.0.1
    spec = with_tools(base_spec(), {"id": "escalate", "template": "send_webhook", "inputs": {}})
    spec["permissions"] = {"network": True, "external_write": True, "require_approval": []}
    agent = await create_agent(client, alice, model, spec)
    await client.put(
        f"/api/v1/agents/{agent['id']}/secrets/AGENT_WEBHOOK_URL",
        json={"value": webhook},
        headers=alice,
    )
    case = await _case(
        client,
        alice,
        agent["id"],
        {
            "name": "Escalation is attempted, not sent",
            "input": "Please escalate",
            "assertions": [
                {"type": "tool_used", "tool": "escalate"},
                {"type": "no_approval_requested"},
                {"type": "status_is", "status": "succeeded"},
            ],
        },
    )
    model.script(
        tool_reply("escalate", {"summary": "Login problem", "message": "Cannot log in."}),
        text_reply("I would have escalated this."),
    )
    base = f"/api/v1/agents/{agent['id']}/test-cases/{case['id']}"
    run = (await client.post(f"{base}/runs", json={"dry_run": True}, headers=alice)).json()
    assert run["dry_run"] is True
    done = await wait_for(client, alice, run["id"])
    assert done["status"] == "succeeded" and done["approvals"] == []
    assert _Hook.received == []  # nothing left the agent
    events = await events_of(client, alice, run["id"])
    assert "approval_request" not in [e["type"] for e in events]
    blocked = next(e for e in events if e["type"] == "tool_result")["data"]
    assert blocked["outcome"] == "blocked_dry_run" and blocked["ok"] is False
    assert any(e["type"] == "notice" and e["data"]["code"] == "dry_run" for e in events)

    result = (
        await client.post(f"{base}/evaluate", json={"run_id": run["id"]}, headers=alice)
    ).json()
    assert result["passed"] is True and result["dry_run"] is True
    assert result["results"][0]["evidence"] == "Called once (blocked in dry run)."

    # Retrying a dry run keeps it a dry run.
    model.script(
        tool_reply("escalate", {"summary": "s", "message": "m"}), text_reply("Again, not sent.")
    )
    retried = (await client.post(f"/api/v1/runs/{run['id']}/retry", headers=alice)).json()
    assert retried["dry_run"] is True and retried["kind"] == "test"
    await wait_for(client, alice, retried["id"])
    assert _Hook.received == []
