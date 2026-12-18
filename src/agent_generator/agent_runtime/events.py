"""Run events.

Every observable thing an agent does is reported as one JSON object. The platform persists
these events and streams them to the browser; the exported CLI prints them. The same
vocabulary is used everywhere so a trace recorded in one place can be read in another.

Event types
-----------
``status``            ``{"status": "running"}``
``notice``            ``{"code": str, "message": str}`` — something the user should know
``task_started``      ``{"task_id", "agent_id", "role", "description"}``
``model_call``        ``{"task_id", "step", "model"}``
``token``             ``{"task_id", "text"}`` — streamed fragment of an assistant reply
``message``           ``{"task_id", "content"}`` — a completed assistant reply
``tool_call``         ``{"task_id", "call_id", "tool", "arguments"}``
``tool_result``       ``{"task_id", "call_id", "tool", "ok", "outcome", "output", "truncated",
                       "sources"?}`` — ``outcome`` is ``ok``, ``denied``, ``blocked_dry_run``,
                       ``failed`` or ``crashed``
``approval_request``  ``{"approval_id", "task_id", "tool", "arguments", "reason"}``
``approval_decision`` ``{"approval_id", "approved", "reason"?}``
``usage``             ``{"prompt_tokens", "completion_tokens", "total_tokens", "model_calls",
                       "measured"}`` — cumulative for the run
``task_finished``     ``{"task_id", "output"}``
``result``            ``{"output", "citations", "usage", "task_outputs"}``
``error``             ``{"code", "message", "retryable"}``
"""

from __future__ import annotations

import json
import sys
import threading
from typing import Any, Callable, Protocol, TextIO


class EventSink(Protocol):
    def emit(self, event_type: str, **payload: Any) -> None: ...


class ListSink:
    """Collects events in memory (tests, programmatic use)."""

    def __init__(self) -> None:
        self.events: list[dict[str, Any]] = []
        self._lock = threading.Lock()

    def emit(self, event_type: str, **payload: Any) -> None:
        with self._lock:
            self.events.append({"type": event_type, **payload})

    def of_type(self, event_type: str) -> list[dict[str, Any]]:
        return [e for e in self.events if e["type"] == event_type]


class JsonLinesSink:
    """Writes one JSON object per line. Used by the worker protocol (stdout)."""

    def __init__(self, stream: TextIO | None = None) -> None:
        self._stream = stream or sys.stdout
        self._lock = threading.Lock()

    def emit(self, event_type: str, **payload: Any) -> None:
        line = json.dumps({"type": event_type, **payload}, ensure_ascii=False, default=str)
        with self._lock:
            self._stream.write(line + "\n")
            self._stream.flush()


class CallbackSink:
    """Forwards events to a callable."""

    def __init__(self, callback: Callable[[dict[str, Any]], None]) -> None:
        self._callback = callback
        self._lock = threading.Lock()

    def emit(self, event_type: str, **payload: Any) -> None:
        with self._lock:
            self._callback({"type": event_type, **payload})


__all__ = ["EventSink", "ListSink", "JsonLinesSink", "CallbackSink"]
