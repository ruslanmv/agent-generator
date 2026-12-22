"""Scripted model server — a TEST DOUBLE, not a model.

An OpenAI-compatible ``/v1/chat/completions`` + ``/v1/models`` HTTP server that answers
deterministically. It exists so the *real* runtime, worker and API can be exercised in CI
without credentials, network access or model nondeterminism. Results produced against it
prove that plumbing, permissions, streaming, cancellation and error handling work; they say
nothing about answer quality. Real-provider tests are separate and are marked as such.

Two ways to drive it:

* **Script** — push exact replies with :meth:`ScriptedModel.script` (unit tests).
* **Rules** — with an empty script it follows simple rules: call the first relevant tool the
  request offers, then answer from the tool result; otherwise echo the request.

Control markers inside the latest user message (rules mode):

``[[fail:NNN]]``   answer with HTTP status NNN
``[[slow:S]]``     wait S seconds before answering
``[[empty]]``      answer with empty content
``[[tool:NAME]]``  call tool NAME (if offered)
``[[notools]]``    answer without calling any tool

Run standalone (used by the end-to-end tests):

    python -m agent_generator.testing.scripted_model --port 9911
"""

from __future__ import annotations

import argparse
import json
import re
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

MODEL_ID = "scripted-test-model"
_MARKER = re.compile(r"\[\[(fail|slow|tool):([^\]]+)\]\]|\[\[(empty|notools)\]\]")
_TOOL_PRIORITY = (
    "knowledge_search",
    "describe_table",
    "query_table",
    "web_search",
    "calculator",
    "read_document",
    "list_documents",
)


def text_reply(content: str) -> dict[str, Any]:
    return {"content": content}


def tool_reply(name: str, arguments: dict[str, Any], call_id: str = "call_1") -> dict[str, Any]:
    return {"tool_calls": [{"id": call_id, "name": name, "arguments": arguments}]}


def error_reply(status: int, message: str = "scripted failure") -> dict[str, Any]:
    return {"status": status, "error": message}


def _words(text: str) -> int:
    return len(re.findall(r"\S+", text or ""))


def _content_of(message: dict[str, Any]) -> str:
    content = message.get("content")
    return content if isinstance(content, str) else json.dumps(content or "")


class ScriptedModel:
    """Owns the HTTP server. Use as a context manager or call start()/stop()."""

    def __init__(
        self, port: int = 0, *, api_key: str | None = None, tools_supported: bool = True
    ) -> None:
        self.api_key = api_key
        self.tools_supported = tools_supported
        self.requests: list[dict[str, Any]] = []
        self._script: deque[dict[str, Any]] = deque()
        self._lock = threading.Lock()
        outer = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_args: Any) -> None:  # keep test output clean
                return

            def _send_json(self, status: int, payload: Any) -> None:
                body = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _authorized(self) -> bool:
                if outer.api_key is None:
                    return True
                return self.headers.get("Authorization") == f"Bearer {outer.api_key}"

            def do_GET(self) -> None:  # noqa: N802 - http.server API
                if not self._authorized():
                    self._send_json(401, {"error": {"message": "invalid api key"}})
                elif self.path.rstrip("/").endswith("/models"):
                    self._send_json(
                        200, {"object": "list", "data": [{"id": MODEL_ID, "object": "model"}]}
                    )
                else:
                    self._send_json(404, {"error": {"message": "not found"}})

            def do_POST(self) -> None:  # noqa: N802 - http.server API
                length = int(self.headers.get("Content-Length") or 0)
                try:
                    request = json.loads(self.rfile.read(length) or b"{}")
                except ValueError:
                    self._send_json(400, {"error": {"message": "invalid json"}})
                    return
                if not self._authorized():
                    self._send_json(401, {"error": {"message": "invalid api key"}})
                    return
                if not self.path.rstrip("/").endswith("/chat/completions"):
                    self._send_json(404, {"error": {"message": "not found"}})
                    return
                if request.get("model") != MODEL_ID:
                    self._send_json(
                        404, {"error": {"message": f"model '{request.get('model')}' not found"}}
                    )
                    return
                if request.get("tools") and not outer.tools_supported:
                    self._send_json(
                        400, {"error": {"message": f"{MODEL_ID} does not support tools"}}
                    )
                    return
                with outer._lock:
                    outer.requests.append(request)
                    reply = outer._script.popleft() if outer._script else None
                if reply is None:
                    reply = outer._rule_reply(request)
                if reply.get("delay"):
                    time.sleep(float(reply["delay"]))
                if reply.get("status"):
                    self._send_json(
                        int(reply["status"]), {"error": {"message": reply.get("error", "error")}}
                    )
                    return
                try:
                    if request.get("stream"):
                        self._send_stream(request, reply)
                    else:
                        self._send_json(200, outer._completion(request, reply))
                except (BrokenPipeError, ConnectionError):
                    return

            def _send_stream(self, request: dict[str, Any], reply: dict[str, Any]) -> None:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "close")
                self.end_headers()

                def emit(obj: Any) -> None:
                    data = obj if isinstance(obj, str) else json.dumps(obj)
                    self.wfile.write(f"data: {data}\n\n".encode("utf-8"))
                    self.wfile.flush()

                def chunk(delta: dict[str, Any], finish: str | None = None) -> dict[str, Any]:
                    return {
                        "object": "chat.completion.chunk",
                        "model": MODEL_ID,
                        "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
                    }

                content = reply.get("content") or ""
                pieces = re.findall(r"\S+\s*", content) or ([content] if content else [])
                pause = float(reply.get("token_delay") or 0)
                for index, piece in enumerate(pieces):
                    delta: dict[str, Any] = {"content": piece}
                    if index == 0:
                        delta["role"] = "assistant"
                    emit(chunk(delta))
                    if pause:
                        time.sleep(pause)
                calls = reply.get("tool_calls") or []
                for index, call in enumerate(calls):
                    emit(
                        chunk(
                            {
                                "tool_calls": [
                                    {
                                        "index": index,
                                        "id": call.get("id", f"call_{index}"),
                                        "type": "function",
                                        "function": {
                                            "name": call["name"],
                                            "arguments": json.dumps(call.get("arguments", {})),
                                        },
                                    }
                                ]
                            }
                        )
                    )
                emit(chunk({}, "tool_calls" if calls else "stop"))
                if (request.get("stream_options") or {}).get("include_usage") and not reply.get(
                    "no_usage"
                ):
                    emit(
                        {
                            "object": "chat.completion.chunk",
                            "model": MODEL_ID,
                            "choices": [],
                            "usage": outer._usage(request, reply),
                        }
                    )
                emit("[DONE]")
                self.close_connection = True

        self._server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
        self._server.daemon_threads = True
        self._thread: threading.Thread | None = None

    # ── lifecycle ────────────────────────────────────────────────────
    @property
    def port(self) -> int:
        return int(self._server.server_address[1])

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}/v1"

    def start(self) -> "ScriptedModel":
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        self._server.shutdown()
        self._server.server_close()

    def __enter__(self) -> "ScriptedModel":
        return self.start()

    def __exit__(self, *_exc: Any) -> None:
        self.stop()

    # ── scripting ────────────────────────────────────────────────────
    def script(self, *replies: dict[str, Any]) -> None:
        """Queue exact replies; they are consumed before the rules apply."""
        with self._lock:
            self._script.extend(replies)

    def reset(self) -> None:
        with self._lock:
            self._script.clear()
            self.requests.clear()

    # ── reply construction ───────────────────────────────────────────
    def _usage(self, request: dict[str, Any], reply: dict[str, Any]) -> dict[str, int]:
        prompt = sum(_words(_content_of(m)) for m in request.get("messages") or [])
        completion = _words(reply.get("content") or "") + 4 * len(reply.get("tool_calls") or [])
        return {
            "prompt_tokens": prompt,
            "completion_tokens": completion,
            "total_tokens": prompt + completion,
        }

    def _completion(self, request: dict[str, Any], reply: dict[str, Any]) -> dict[str, Any]:
        message: dict[str, Any] = {"role": "assistant", "content": reply.get("content") or ""}
        calls = reply.get("tool_calls") or []
        if calls:
            message["tool_calls"] = [
                {
                    "id": c.get("id", f"call_{i}"),
                    "type": "function",
                    "function": {
                        "name": c["name"],
                        "arguments": json.dumps(c.get("arguments", {})),
                    },
                }
                for i, c in enumerate(calls)
            ]
        body: dict[str, Any] = {
            "object": "chat.completion",
            "model": MODEL_ID,
            "choices": [
                {"index": 0, "message": message, "finish_reason": "tool_calls" if calls else "stop"}
            ],
        }
        if not reply.get("no_usage"):
            body["usage"] = self._usage(request, reply)
        return body

    def _rule_reply(self, request: dict[str, Any]) -> dict[str, Any]:
        messages = request.get("messages") or []
        last = messages[-1] if messages else {}
        last_user = next((m for m in reversed(messages) if m.get("role") == "user"), {})
        user_text = _content_of(last_user)
        reply: dict[str, Any] = {}
        forced_tool = None
        no_tools = False
        for match in _MARKER.finditer(user_text):
            kind, value, flag = match.group(1), match.group(2), match.group(3)
            if kind == "fail":
                return error_reply(int(value))
            if kind == "slow":
                reply["delay"] = float(value)
            if kind == "tool":
                forced_tool = value.strip()
            if flag == "empty":
                return {**reply, "content": ""}
            if flag == "notools":
                no_tools = True
        clean = _MARKER.sub("", user_text).strip()

        # Planner request: answer with a specification.
        if "ProjectSpec JSON" in user_text:
            reply["content"] = "```json\n" + json.dumps(_planned_spec(), indent=2) + "\n```"
            return reply

        offered = [t["function"]["name"] for t in request.get("tools") or []]
        if last.get("role") == "tool":
            result = _content_of(last)
            body = re.sub(r"</?tool_result[^>]*>", "", result).strip()
            citation = " [1]" if "[1]" in body else ""
            reply["content"] = f"According to the tool result: {body[:400]}{citation}"
            return reply
        if offered and not no_tools:
            name = forced_tool if forced_tool in offered else None
            if name is None and forced_tool is None:
                name = next((t for t in _TOOL_PRIORITY if t in offered), None)
            if name is not None:
                reply.update(tool_reply(name, _arguments_for(name, clean, request)))
                return reply
        reply["content"] = f"Scripted answer to: {clean[:200]}"
        return reply


def _arguments_for(name: str, text: str, request: dict[str, Any]) -> dict[str, Any]:
    schema = next(
        (
            t["function"].get("parameters", {})
            for t in request.get("tools") or []
            if t["function"]["name"] == name
        ),
        {},
    )
    properties = schema.get("properties", {})
    if "query" in properties:
        return {"query": text[:200] or "overview"}
    if "expression" in properties:
        found = re.search(r"[-+*/().\d\s]{3,}", text)
        return {"expression": (found.group(0).strip() if found else "") or "1+1"}
    if "url" in properties:
        found = re.search(r"https?://\S+", text)
        return {"url": found.group(0) if found else "https://example.com"}
    if "summary" in properties and "message" in properties:
        return {"summary": "Scripted escalation", "message": text[:500] or "Scripted message"}
    return {}


def _planned_spec() -> dict[str, Any]:
    return {
        "name": "scripted-plan",
        "description": "Plan produced by the scripted test model",
        "framework": "langgraph",
        "artifact_mode": "code_only",
        "agents": [
            {
                "id": "assistant",
                "role": "Assistant",
                "goal": "Help the user with their request",
                "backstory": "A careful assistant.",
                "tools": [],
            }
        ],
        "tasks": [
            {
                "id": "respond",
                "description": "Respond to the user's request",
                "agent_id": "assistant",
                "expected_output": "A helpful answer",
                "depends_on": [],
            }
        ],
        "tools": [],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Scripted model server (test double).")
    parser.add_argument("--port", type=int, default=9911)
    parser.add_argument("--api-key", default=None)
    args = parser.parse_args(argv)
    server = ScriptedModel(args.port, api_key=args.api_key).start()
    print(
        f"scripted model (TEST DOUBLE) listening on {server.base_url} — model id: {MODEL_ID}",
        flush=True,
    )
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        server.stop()
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())


__all__ = ["MODEL_ID", "ScriptedModel", "error_reply", "text_reply", "tool_reply"]
