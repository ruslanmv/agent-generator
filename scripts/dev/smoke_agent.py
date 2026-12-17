"""Run the reference Document Assistant against a real model, printing every event.

    .venv/Scripts/python.exe scripts/dev/smoke_agent.py "What is the hotel cap in Copenhagen?"
    python scripts/dev/smoke_agent.py --base-url https://host/v1 --model qwen2.5:1.5b "question"

Defaults to a local Ollama with qwen2.5:3b. The API key, if any, comes from AG_PROBE_KEY.
This exercises the same runtime the platform's workers and exported projects use, with a
small built-in policy document as the knowledge base. Nothing here is mocked.
"""

from __future__ import annotations

import argparse
import json
import os
import time
from typing import Any

from agent_generator.agent_runtime.events import CallbackSink
from agent_generator.agent_runtime.knowledge import KnowledgeIndex, chunk_segments, extract_segments
from agent_generator.agent_runtime.llm import ChatClient
from agent_generator.agent_runtime.runner import run_agent

POLICY = b"""Acme Corp Travel Policy (2026 edition)

Section 1. Flights. Employees must book economy class for flights shorter than six hours.
Business class is permitted only for flights longer than six hours and requires director approval.

Section 2. Hotels. The nightly hotel cap is 180 euros in Copenhagen and 150 euros in all other cities.

Section 3. Meals. The daily meal allowance is 55 euros. Alcohol is never reimbursed.

Section 4. Expense reports must be submitted within 14 days of returning from a trip.
"""


def build_spec(model: str) -> dict[str, Any]:
    return {
        "name": "doc-assistant",
        "description": "Answers questions about documents",
        "framework": "langgraph",
        "llm": {"provider": "openai-compatible", "model": model, "temperature": 0, "max_tokens": 400},
        "instructions": "Answer briefly and cite the passages you used.",
        "agents": [
            {
                "id": "assistant",
                "role": "Document Assistant",
                "goal": "Answer questions from the user's documents with citations",
                "tools": ["knowledge_search", "calculator"],
            }
        ],
        "tasks": [
            {
                "id": "answer",
                "description": "Answer the user's question using the documents.",
                "agent_id": "assistant",
                "expected_output": "A short answer with citations",
                "depends_on": [],
            }
        ],
        "tools": [
            {"id": "knowledge_search", "template": "knowledge_search", "inputs": {}},
            {"id": "calculator", "template": "calculator", "inputs": {}},
        ],
        "knowledge": {"enabled": True, "top_k": 3},
        "permissions": {},
        "limits": {"max_steps": 6, "max_tool_calls": 8},
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("question", nargs="?", default="What is the nightly hotel cap in Copenhagen?")
    parser.add_argument("--base-url", default="http://127.0.0.1:11434/v1")
    parser.add_argument("--model", default="qwen2.5:3b")
    parser.add_argument("--tokens", action="store_true", help="also print streamed token events")
    args = parser.parse_args()

    index = KnowledgeIndex(
        chunk_segments(
            extract_segments("travel-policy.txt", POLICY), doc_id="d1", document="travel-policy.txt", max_chars=300
        )
    )

    def show(event: dict[str, Any]) -> None:
        if event["type"] == "token" and not args.tokens:
            return
        print(json.dumps(event, ensure_ascii=False)[:420])

    started = time.monotonic()
    client = ChatClient(args.base_url, args.model, os.environ.get("AG_PROBE_KEY"))
    run_agent(build_spec(args.model), args.question, client=client, sink=CallbackSink(show), knowledge=index)
    print(f"elapsed {time.monotonic() - started:.1f}s")


if __name__ == "__main__":
    main()
