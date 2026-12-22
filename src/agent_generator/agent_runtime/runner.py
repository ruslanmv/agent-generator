"""Run a whole agent: validate, execute the workflow, assemble the result."""

from __future__ import annotations

import json
import re
import uuid
from pathlib import Path
from typing import Any, Mapping

from .events import EventSink, ListSink
from .executor import RunError, RunState, TaskExecutor
from .graph import leaf_task_ids, ordered_tasks, run_workflow
from .llm import ChatClient
from .tools import ApprovalHandler, ToolBox, check_spec_tools

SPEC_FILENAME = "agent.spec.json"
_CITATION_RE = re.compile(r"\[(\d{1,3})\]")


def load_spec(path: str | Path | None = None) -> dict[str, Any]:
    """Load the locked specification.

    In a generated project the specification ships inside the package, next to the vendored
    runtime (``<package>/agent.spec.json``).
    """
    file = Path(path) if path else Path(__file__).resolve().parent.parent / SPEC_FILENAME
    if not file.exists():
        raise RunError("spec_missing", f"Agent specification not found at {file}.")
    try:
        data = json.loads(file.read_text(encoding="utf-8"))
    except ValueError as exc:
        raise RunError("invalid_spec", f"{file} is not valid JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise RunError("invalid_spec", f"{file} must contain a JSON object.")
    return data


def trim_history(
    spec: Mapping[str, Any], history: list[dict[str, Any]] | None
) -> list[dict[str, str]]:
    """Apply the specification's memory settings to prior conversation turns."""
    memory = spec.get("memory") or {}
    if not history or not memory.get("conversation", True):
        return []
    max_turns = int(memory.get("max_turns", 20))
    if max_turns <= 0:
        return []
    cleaned = [
        {"role": str(m["role"]), "content": str(m["content"])}
        for m in history
        if isinstance(m, dict) and m.get("role") in ("user", "assistant") and m.get("content")
    ]
    return cleaned[-2 * max_turns :]


def run_agent(
    spec: Mapping[str, Any],
    user_input: str,
    *,
    client: ChatClient,
    sink: EventSink | None = None,
    history: list[dict[str, Any]] | None = None,
    knowledge: Any = None,
    files_dir: str | Path | None = None,
    approvals: ApprovalHandler | None = None,
    env: Mapping[str, str] | None = None,
    tool_mode: str = "auto",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Execute the agent on ``user_input`` and return the result.

    ``dry_run`` refuses every tool that changes external systems (catalogue ``writes``);
    the refusal is reported to the model and in the trace, and no approval is requested.

    Raises :class:`~.executor.RunError` or :class:`~.llm.LLMError` on failure — a run either
    produces a real result or fails loudly.
    """
    sink = sink or ListSink()
    text = (user_input or "").strip()
    if not text:
        raise RunError("empty_input", "Give the agent something to work on.")
    if tool_mode not in ("auto", "native", "prompted"):
        raise RunError("invalid_config", f"Unknown tool mode '{tool_mode}'.")
    errors, _warnings = check_spec_tools(spec)
    if errors:
        raise RunError(
            "invalid_spec", "The agent configuration is not runnable: " + " ".join(errors)
        )

    state = RunState(tool_mode=tool_mode)

    def guarded_approvals(request: dict[str, Any]) -> tuple[bool, str]:
        approval_id = uuid.uuid4().hex[:12]
        sink.emit(
            "approval_request",
            approval_id=approval_id,
            task_id=request.get("task_id", ""),
            tool=request["tool"],
            arguments=request["arguments"],
            reason="This action changes something outside the agent and needs your approval.",
        )
        assert approvals is not None
        approved, reason = approvals({**request, "approval_id": approval_id})
        sink.emit(
            "approval_decision", approval_id=approval_id, approved=bool(approved), reason=reason
        )
        return bool(approved), reason

    toolbox = ToolBox(
        spec,
        env=dict(env or {}),
        knowledge=knowledge,
        files_dir=Path(files_dir) if files_dir else None,
        approvals=guarded_approvals if approvals is not None else None,
        cite=state.cite,
        dry_run=dry_run,
    )
    executor = TaskExecutor(spec, client, toolbox, sink, state)
    prior = trim_history(spec, history)

    sink.emit("status", status="running")
    if dry_run:
        sink.emit(
            "notice",
            code="dry_run",
            message=(
                "Dry run: tools that change external systems are blocked and nothing is sent. "
                "Read-only tools still run."
            ),
        )
    outputs = run_workflow(
        spec,
        lambda task, upstream: executor.run_task(task, text, history=prior, upstream=upstream),
    )

    leaves = leaf_task_ids(spec)
    if len(leaves) == 1:
        output = outputs.get(leaves[0], "")
    else:
        by_id = {str(t["id"]): t for t in ordered_tasks(spec)}
        output = "\n\n".join(
            f"## {by_id[leaf].get('description') or leaf}\n{outputs.get(leaf, '')}"
            for leaf in leaves
        )
    if not output.strip():
        raise RunError("empty_result", "The agent finished without producing a result.")

    cited = {int(n) for n in _CITATION_RE.findall(output)}
    citations = [{**c, "cited": c["n"] in cited} for c in state.citations]
    result = {
        "output": output,
        "citations": citations,
        "usage": state.usage.as_dict(),
        "task_outputs": outputs,
        "tool_calls": toolbox.calls_used,
    }
    sink.emit("result", **result)
    return result


__all__ = ["SPEC_FILENAME", "load_spec", "run_agent", "trim_history"]
