"""Probe an OpenAI-compatible model endpoint: model list, chat, tool calling, streaming.

    .venv/Scripts/python.exe scripts/dev/probe_model.py                       # local Ollama
    python scripts/dev/probe_model.py --base-url https://host/v1 --model qwen2.5:1.5b
    AG_PROBE_KEY=sk-... python scripts/dev/probe_model.py --base-url https://api.example.com/v1 --model m

Uses only the standard library, so it works before anything else is installed.
The API key is read from AG_PROBE_KEY (never pass secrets on the command line).
"""

from __future__ import annotations

import argparse
import json
import os
import time
import urllib.error
import urllib.request
from typing import Any

ADD_TOOL = {
    "type": "function",
    "function": {
        "name": "add",
        "description": "Add two integers",
        "parameters": {
            "type": "object",
            "properties": {"a": {"type": "integer"}, "b": {"type": "integer"}},
            "required": ["a", "b"],
        },
    },
}


def call(
    base: str, path: str, payload: dict[str, Any] | None, key: str | None, timeout: float
) -> tuple[Any, float, bytes]:
    headers = {"Content-Type": "application/json", "User-Agent": "agent-generator-probe"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    data = json.dumps(payload).encode() if payload is not None else None
    request = urllib.request.Request(base + path, data=data, headers=headers)  # noqa: S310
    started = time.monotonic()
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310
            return response.status, time.monotonic() - started, response.read()
    except urllib.error.HTTPError as exc:
        return exc.code, time.monotonic() - started, exc.read()
    except Exception as exc:  # noqa: BLE001 — report any failure
        return f"error: {exc!r}", time.monotonic() - started, b""


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base-url", default="http://127.0.0.1:11434/v1")
    parser.add_argument("--model", default="qwen2.5:3b")
    parser.add_argument("--timeout", type=float, default=300)
    args = parser.parse_args()
    base = args.base_url.rstrip("/")
    if not base.endswith("/v1"):
        base += "/v1"
    key = os.environ.get("AG_PROBE_KEY")

    status, seconds, body = call(base, "/models", None, key, args.timeout)
    ids = []
    if status == 200:
        ids = [m.get("id") for m in json.loads(body).get("data", [])]
    print(f"models     {status} {seconds:5.1f}s {ids[:12]}")

    chat = {
        "model": args.model,
        "messages": [{"role": "user", "content": "Reply with exactly: pong"}],
        "max_tokens": 50,
    }
    status, seconds, body = call(base, "/chat/completions", chat, key, args.timeout)
    reply = ""
    if status == 200:
        reply = json.loads(body)["choices"][0]["message"].get("content", "")
    print(f"chat       {status} {seconds:5.1f}s {reply[:80]!r} {body[:200] if status != 200 else ''}")

    tools = {
        "model": args.model,
        "messages": [{"role": "user", "content": "Use the add tool to compute 2317 + 5861."}],
        "tools": [ADD_TOOL],
        "max_tokens": 200,
    }
    status, seconds, body = call(base, "/chat/completions", tools, key, args.timeout)
    calls: Any = None
    if status == 200:
        calls = json.loads(body)["choices"][0]["message"].get("tool_calls")
    print(f"tools      {status} {seconds:5.1f}s {json.dumps(calls)[:200] if calls else 'no tool call'}")

    stream = {**chat, "stream": True, "stream_options": {"include_usage": True}}
    status, seconds, body = call(base, "/chat/completions", stream, key, args.timeout)
    lines = [line for line in body.decode(errors="replace").splitlines() if line.startswith("data:")]
    usage = any('"usage"' in line and '"total_tokens"' in line for line in lines)
    print(f"streaming  {status} {seconds:5.1f}s {len(lines)} chunks, usage reported: {usage}")


if __name__ == "__main__":
    main()
