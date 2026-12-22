"""Worker protocol: run one job in an isolated child process.

The hosting platform never imports agent code into its own process. It starts this module
as a child process and talks to it over pipes:

* **stdin, first line** — the job, one JSON object::

      {"input": "...", "history": [...], "llm": {"base_url", "model", "api_key", "timeout"},
       "knowledge_index": "<path>|null", "files_dir": "<path>|null",
       "env": {"NAME": "value"}, "tool_mode": "auto", "approvals": true, "dry_run": false}

  ``dry_run: true`` refuses every tool that changes external systems (see :class:`ToolBox`).

* **stdout** — one JSON event per line (see :mod:`.events`).
* **stdin, later lines** — approval decisions ``{"approval_id", "approved", "reason"}``.

The model credential travels in the job on stdin, never in ``argv`` or the process
environment, so it is not visible in process listings. Tools see only the ``env`` mapping
from the job — not this process's environment.

Exit status: ``0`` after a ``result`` event, ``1`` after an ``error`` event.
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Any

from .events import JsonLinesSink
from .executor import RunError
from .knowledge import KnowledgeIndex
from .llm import ChatClient, LLMError
from .runner import load_spec, run_agent


def _read_job() -> dict[str, Any]:
    line = sys.stdin.readline()
    if not line.strip():
        raise RunError("invalid_job", "No job was provided on standard input.")
    try:
        job = json.loads(line)
    except ValueError as exc:
        raise RunError("invalid_job", f"The job is not valid JSON: {exc}") from exc
    if not isinstance(job, dict):
        raise RunError("invalid_job", "The job must be a JSON object.")
    return job


def _stdin_approvals(request: dict[str, Any]) -> tuple[bool, str]:
    """Block until the supervisor answers this approval request (EOF = declined)."""
    wanted = request.get("approval_id")
    while True:
        line = sys.stdin.readline()
        if not line:
            return False, "No decision was received."
        try:
            decision = json.loads(line)
        except ValueError:
            continue
        if isinstance(decision, dict) and decision.get("approval_id") == wanted:
            return bool(decision.get("approved")), str(decision.get("reason") or "")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Agent worker (JSON-lines protocol).")
    parser.add_argument("--spec", default=None, help="Path to agent.spec.json (default: bundled).")
    args = parser.parse_args(argv)

    for stream in (sys.stdin, sys.stdout):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8")
    sink = JsonLinesSink(sys.stdout)

    try:
        job = _read_job()
        spec = load_spec(args.spec)
        llm = job.get("llm") or {}
        if not llm.get("base_url") or not llm.get("model"):
            raise RunError("model_not_configured", "The job does not name a model endpoint.")
        client = ChatClient(
            str(llm["base_url"]),
            str(llm["model"]),
            llm.get("api_key") or None,
            timeout=float(llm.get("timeout") or 120),
        )
        knowledge = (
            KnowledgeIndex.load(job["knowledge_index"]) if job.get("knowledge_index") else None
        )
        run_agent(
            spec,
            str(job.get("input") or ""),
            client=client,
            sink=sink,
            history=job.get("history") or [],
            knowledge=knowledge,
            files_dir=job.get("files_dir") or None,
            approvals=_stdin_approvals if job.get("approvals") else None,
            env={str(k): str(v) for k, v in (job.get("env") or {}).items()},
            tool_mode=str(job.get("tool_mode") or "auto"),
            dry_run=job.get("dry_run") is True,
        )
        return 0
    except LLMError as exc:
        sink.emit("error", code=exc.code, message=exc.message, retryable=exc.retryable)
    except RunError as exc:
        sink.emit("error", code=exc.code, message=exc.message, retryable=exc.retryable)
    except Exception as exc:  # noqa: BLE001 - report, never swallow
        sink.emit(
            "error",
            code="runtime_crash",
            message=f"The agent runtime crashed: {type(exc).__name__}: {exc}",
            retryable=False,
        )
    return 1


if __name__ == "__main__":  # pragma: no cover - exercised through subprocess tests
    raise SystemExit(main())
