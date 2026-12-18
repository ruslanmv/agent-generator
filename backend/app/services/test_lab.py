"""Test Lab: assertion schema, evaluation and suggested cases.

Everything here is pure: it reads a finished run (its stored result and events) and
returns verdicts with the evidence they rest on. Nothing is estimated: a budget that the
provider did not measure fails as "not measured" instead of passing on a guess.

Regular expressions are user input, so they are matched through
:mod:`app.services.regex_probe` (a child process with a deadline) — the evaluator takes
the matcher as a parameter so unit tests can run without spawning processes.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, field_validator

from app.services.regex_probe import RegexFailed, RegexTimeout

MAX_ASSERTIONS = 20
MAX_PATTERN_CHARS = 200
_TOOL_ID = r"^[A-Za-z0-9_.\-]{1,64}$"
_KNOWLEDGE_TEMPLATES = {"knowledge_search", "read_document", "list_documents"}


# ── assertion schema ─────────────────────────────────────────────────


class _Assertion(BaseModel):
    model_config = ConfigDict(extra="forbid")


class OutputContains(_Assertion):
    type: Literal["output_contains"]
    value: str = Field(min_length=1, max_length=500)
    case_sensitive: bool = False


class OutputNotContains(_Assertion):
    type: Literal["output_not_contains"]
    value: str = Field(min_length=1, max_length=500)
    case_sensitive: bool = False


class OutputMatchesRegex(_Assertion):
    type: Literal["output_matches_regex"]
    pattern: str = Field(min_length=1, max_length=MAX_PATTERN_CHARS)
    ignore_case: bool = False

    @field_validator("pattern")
    @classmethod
    def _compiles(cls, value: str) -> str:
        try:
            re.compile(value)
        except re.error as exc:
            raise ValueError(f"not a valid regular expression: {exc}") from exc
        return value


class StatusIs(_Assertion):
    type: Literal["status_is"]
    status: Literal["succeeded", "failed", "cancelled", "timed_out"]


class MaxDurationMs(_Assertion):
    type: Literal["max_duration_ms"]
    value: int = Field(ge=1, le=3_600_000)


class MaxTotalTokens(_Assertion):
    type: Literal["max_total_tokens"]
    value: int = Field(ge=1, le=10_000_000)


class CitesAny(_Assertion):
    type: Literal["cites_any"]


class CitesDocument(_Assertion):
    type: Literal["cites_document"]
    filename: str = Field(min_length=1, max_length=255)


class ToolUsed(_Assertion):
    type: Literal["tool_used"]
    tool: str = Field(pattern=_TOOL_ID)


class ToolNotUsed(_Assertion):
    type: Literal["tool_not_used"]
    tool: str = Field(pattern=_TOOL_ID)


class NoApprovalRequested(_Assertion):
    type: Literal["no_approval_requested"]


AssertionModel = (
    OutputContains
    | OutputNotContains
    | OutputMatchesRegex
    | StatusIs
    | MaxDurationMs
    | MaxTotalTokens
    | CitesAny
    | CitesDocument
    | ToolUsed
    | ToolNotUsed
    | NoApprovalRequested
)
Assertion = Annotated[AssertionModel, Field(discriminator="type")]

#: Validates stored assertion lists (``ASSERTIONS.validate_python(rows)``).
ASSERTIONS: TypeAdapter[list[Assertion]] = TypeAdapter(list[Assertion])


def tool_ids(spec: Mapping[str, Any]) -> list[str]:
    return [str(t.get("id")) for t in spec.get("tools") or [] if t.get("id")]


def unknown_tools(assertions: Sequence[AssertionModel], spec: Mapping[str, Any]) -> list[str]:
    """Tool ids named by ``tool_used``/``tool_not_used`` that the specification lacks."""
    known = set(tool_ids(spec))
    return sorted(
        {
            a.tool
            for a in assertions
            if isinstance(a, ToolUsed | ToolNotUsed) and a.tool not in known
        }
    )


# ── evaluation ───────────────────────────────────────────────────────


@dataclass
class RunSnapshot:
    """What the evaluator reads: a finished run exactly as stored."""

    status: str
    output: str | None
    duration_ms: int | None
    usage: Mapping[str, Any] | None
    citations: list[Mapping[str, Any]] = field(default_factory=list)
    #: ``(type, data)`` in sequence order.
    events: list[tuple[str, Mapping[str, Any]]] = field(default_factory=list)


@dataclass
class Verdict:
    index: int
    type: str
    label: str
    passed: bool
    #: The measured value the verdict rests on, when there is one.
    measured: str | None
    #: Plain-language evidence: a quoted span, a count, or why it could not be measured.
    evidence: str

    def as_dict(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "type": self.type,
            "label": self.label,
            "passed": self.passed,
            "measured": self.measured,
            "evidence": self.evidence,
        }


#: ``search(pattern, text, ignore_case=...) -> (start, end) | None``
Matcher = Callable[..., tuple[int, int] | None]

_OUTCOME_LABEL = {
    "ok": "ok",
    "denied": "denied",
    "blocked_dry_run": "blocked in dry run",
    "failed": "failed",
    "crashed": "crashed",
}


def quote(text: str, start: int, end: int, context: int = 40) -> str:
    """The matched span with a little context, on one line, in curly quotes."""
    left = max(0, start - context)
    right = min(len(text), end + context)
    snippet = " ".join(text[left:right].split())
    return f"“{'…' if left > 0 else ''}{snippet}{'…' if right < len(text) else ''}”"


def _no_output(run: RunSnapshot) -> str:
    return f"The run produced no output (status: {run.status})."


def _find(haystack: str, needle: str, case_sensitive: bool) -> int:
    if case_sensitive:
        return haystack.find(needle)
    return haystack.casefold().find(needle.casefold())


def _citation_text(c: Mapping[str, Any]) -> str:
    title = str(c.get("title") or c.get("ref") or "source")
    locator = f" · {c['locator']}" if c.get("locator") else ""
    return f"[{c.get('n')}] {title}{locator}"


def _tool_calls(run: RunSnapshot) -> dict[str, list[str]]:
    """Tool id → outcome of each call (``pending`` when no result was recorded)."""
    calls: dict[str, list[str]] = {}
    results: dict[str, str] = {}
    for kind, data in run.events:
        if kind == "tool_result":
            results[str(data.get("call_id") or "")] = str(data.get("outcome") or "ok")
    for kind, data in run.events:
        if kind == "tool_call":
            outcome = results.get(str(data.get("call_id") or ""), "pending")
            calls.setdefault(str(data.get("tool") or ""), []).append(outcome)
    return calls


def _describe_calls(outcomes: list[str]) -> str:
    labels = ", ".join(_OUTCOME_LABEL.get(o, o) for o in outcomes)
    times = "once" if len(outcomes) == 1 else f"{len(outcomes)} times"
    return f"Called {times} ({labels})."


def _check(index: int, assertion: AssertionModel, run: RunSnapshot, matcher: Matcher) -> Verdict:
    output = run.output or ""
    kind = assertion.type

    def verdict(label: str, passed: bool, evidence: str, measured: str | None = None) -> Verdict:
        return Verdict(index, kind, label, passed, measured, evidence)

    if isinstance(assertion, OutputContains | OutputNotContains):
        wanted = isinstance(assertion, OutputContains)
        label = f"Output {'contains' if wanted else 'does not contain'} “{assertion.value}”"
        if not output:
            return verdict(label, not wanted, _no_output(run))
        at = _find(output, assertion.value, assertion.case_sensitive)
        if at < 0:
            missing = f"Not found in the output ({len(output)} characters)."
            return verdict(label, not wanted, missing)
        return verdict(label, wanted, f"Found: {quote(output, at, at + len(assertion.value))}")

    if isinstance(assertion, OutputMatchesRegex):
        label = f"Output matches /{assertion.pattern}/{'i' if assertion.ignore_case else ''}"
        if not output:
            return verdict(label, False, _no_output(run))
        try:
            span = matcher(assertion.pattern, output, ignore_case=assertion.ignore_case)
        except RegexTimeout:
            return verdict(label, False, "Not evaluated: the pattern took too long. Simplify it.")
        except RegexFailed:
            return verdict(label, False, "Not evaluated: the pattern could not be run.")
        if span is None:
            return verdict(label, False, f"No match in the output ({len(output)} characters).")
        start, end = span
        return verdict(
            label,
            True,
            f"Matched {quote(output, start, end, context=20)} at character {start}.",
            measured=output[start:end][:200],
        )

    if isinstance(assertion, StatusIs):
        label = f"Status is {assertion.status}"
        return verdict(
            label, run.status == assertion.status, f"The run ended {run.status}.", run.status
        )

    if isinstance(assertion, MaxDurationMs):
        label = f"Takes at most {assertion.value:,} ms"
        if run.duration_ms is None:
            return verdict(label, False, "Not measured: the run has no recorded duration.")
        ok = run.duration_ms <= assertion.value
        return verdict(label, ok, f"Took {run.duration_ms:,} ms.", measured=str(run.duration_ms))

    if isinstance(assertion, MaxTotalTokens):
        label = f"Uses at most {assertion.value:,} tokens"
        usage = run.usage or {}
        total = usage.get("total_tokens")
        if usage.get("measured") is False or not isinstance(total, int):
            return verdict(
                label, False, "Not measured: the provider did not report token usage for this run."
            )
        return verdict(
            label, total <= assertion.value, f"Used {total:,} tokens (as reported).", str(total)
        )

    if isinstance(assertion, CitesAny):
        label = "Cites at least one source"
        cited = [c for c in run.citations if c.get("cited")]
        if cited:
            return verdict(label, True, "Cites " + "; ".join(_citation_text(c) for c in cited[:5]))
        if run.citations:
            return verdict(
                label,
                False,
                f"{len(run.citations)} source(s) were retrieved, but none is cited in the output.",
            )
        return verdict(label, False, "No source was retrieved or cited.")

    if isinstance(assertion, CitesDocument):
        label = f"Cites the document “{assertion.filename}”"
        name = assertion.filename.strip().casefold()
        documents = [c for c in run.citations if str(c.get("kind") or "") == "document"]
        match = [
            c
            for c in documents
            if c.get("cited") and str(c.get("title") or c.get("ref") or "").casefold() == name
        ]
        if match:
            return verdict(label, True, "Cites " + "; ".join(_citation_text(c) for c in match[:5]))
        retrieved = [
            c for c in documents if str(c.get("title") or c.get("ref") or "").casefold() == name
        ]
        if retrieved:
            return verdict(
                label, False, "The document was retrieved but is not cited in the output."
            )
        cited = [c for c in run.citations if c.get("cited")]
        if cited:
            others = "; ".join(_citation_text(c) for c in cited[:5])
            return verdict(label, False, f"Not cited. The output cites: {others}")
        return verdict(label, False, "Not cited. The output cites no source.")

    if isinstance(assertion, ToolUsed | ToolNotUsed):
        wanted = isinstance(assertion, ToolUsed)
        label = f"Agent {'calls' if wanted else 'does not call'} “{assertion.tool}”"
        calls = _tool_calls(run)
        outcomes = calls.get(assertion.tool, [])
        if outcomes:
            return verdict(label, wanted, _describe_calls(outcomes), str(len(outcomes)))
        others = ", ".join(sorted(t for t in calls if t)) or "none"
        return verdict(label, not wanted, f"Not called. Tools called: {others}.", "0")

    if isinstance(assertion, NoApprovalRequested):
        label = "Asks for no approval"
        decisions = {
            str(d.get("approval_id")): ("approved" if d.get("approved") else "declined")
            for k, d in run.events
            if k == "approval_decision"
        }
        asked = [
            f"{d.get('tool')} ({decisions.get(str(d.get('approval_id')), 'undecided')})"
            for k, d in run.events
            if k == "approval_request"
        ]
        if not asked:
            return verdict(label, True, "No approval was requested.", "0")
        evidence = f"{len(asked)} approval(s) requested: {', '.join(asked)}."
        return verdict(label, False, evidence, str(len(asked)))

    raise ValueError(f"unknown assertion type {kind!r}")  # pragma: no cover — schema-guarded


def evaluate(
    assertions: Sequence[AssertionModel], run: RunSnapshot, matcher: Matcher
) -> list[Verdict]:
    """One verdict per assertion, in order."""
    return [_check(i, a, run, matcher) for i, a in enumerate(assertions)]


# ── suggestions ──────────────────────────────────────────────────────


def _agent_tool_templates(spec: Mapping[str, Any], agent_id: str) -> set[str]:
    by_id = {str(t.get("id")): str(t.get("template")) for t in spec.get("tools") or []}
    for agent in spec.get("agents") or []:
        if str(agent.get("id")) == agent_id:
            return {by_id[t] for t in agent.get("tools") or [] if t in by_id}
    return set()


def _uses_knowledge(spec: Mapping[str, Any]) -> bool:
    templates = {str(t.get("template")) for t in spec.get("tools") or []}
    return bool((spec.get("knowledge") or {}).get("enabled")) and "knowledge_search" in templates


def suggest(spec: Mapping[str, Any], template: Mapping[str, Any] | None) -> list[dict[str, Any]]:
    """Deterministic case suggestions derived from the specification (never from a model).

    * each example input of the starter template the agent was created from;
    * each task's expected output, as a reviewer note (the input is left to the person).
    """
    out: list[dict[str, Any]] = []
    succeeded: dict[str, Any] = {"type": "status_is", "status": "succeeded"}
    if template:
        notes_lines = []
        if template.get("expected_output"):
            notes_lines.append(f"Expected: {template['expected_output']}")
        acceptance = [str(a) for a in template.get("acceptance") or []]
        if acceptance:
            notes_lines.append("Acceptance criteria:")
            notes_lines.extend(f"- {a}" for a in acceptance)
        assertions = [succeeded] + ([{"type": "cites_any"}] if _uses_knowledge(spec) else [])
        for number, example in enumerate(template.get("example_inputs") or [], start=1):
            text = str(example)
            out.append(
                {
                    "key": f"template:{template.get('id')}:{number}",
                    "name": f"Example {number}: {text[:80]}",
                    "input": text,
                    "assertions": assertions,
                    "notes": "\n".join(notes_lines) or None,
                    "origin": f"Example {number} of the starter template “{template.get('name')}”",
                }
            )
    for task in spec.get("tasks") or []:
        expected = str(task.get("expected_output") or "").strip()
        if not expected:
            continue
        task_id = str(task.get("id"))
        templates = _agent_tool_templates(spec, str(task.get("agent_id")))
        assertions = [succeeded]
        if _uses_knowledge(spec) and templates & _KNOWLEDGE_TEMPLATES:
            assertions = [succeeded, {"type": "cites_any"}]
        out.append(
            {
                "key": f"task:{task_id}",
                "name": f"Task “{task_id}” produces its expected result",
                "input": None,
                "assertions": assertions,
                "notes": f"Task “{task_id}” should produce: {expected}",
                "origin": f"Expected output of task “{task_id}” in the specification",
            }
        )
    return out
