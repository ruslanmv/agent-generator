"""REAL-MODEL smoke test — talks to an actual LLM, not the scripted double.

Skipped (and reported as skipped) unless a model is reachable. Configure with:

    AG_REAL_MODEL_URL   OpenAI-compatible base URL   (default http://127.0.0.1:11434/v1)
    AG_REAL_MODEL       model id                     (default qwen2.5:3b)
    AG_REAL_MODEL_KEY   API key                      (optional)

Assertions are deliberately tolerant of wording: they check that a real model, real tool
calls and real retrieval produce a grounded answer.
"""

from __future__ import annotations

import os

import pytest

from agent_generator.agent_runtime.events import ListSink
from agent_generator.agent_runtime.knowledge import KnowledgeIndex, chunk_segments, extract_segments
from agent_generator.agent_runtime.llm import ChatClient, LLMError
from agent_generator.agent_runtime.runner import run_agent

from .conftest import make_spec, with_tools

URL = os.environ.get("AG_REAL_MODEL_URL", "http://127.0.0.1:11434/v1")
MODEL = os.environ.get("AG_REAL_MODEL", "qwen2.5:3b")
KEY = os.environ.get("AG_REAL_MODEL_KEY") or None

pytestmark = pytest.mark.real_model


@pytest.fixture(scope="module")
def real_client() -> ChatClient:
    client = ChatClient(URL, MODEL, KEY, timeout=180, max_retries=1)
    try:
        available = ChatClient(URL, MODEL, KEY, timeout=5, max_retries=0).list_models()
    except LLMError as exc:
        pytest.skip(f"no real model reachable at {URL}: {exc.code}")
    if MODEL not in available:
        pytest.skip(f"model {MODEL!r} is not available at {URL} (found: {available[:5]})")
    return client


def test_real_model_answers_from_documents_with_a_real_tool_call(real_client):
    policy = (
        b"Acme travel policy.\n\nHotels: the nightly hotel cap is 180 euros in Copenhagen and "
        b"150 euros in all other cities.\n\nMeals: the daily meal allowance is 55 euros."
    )
    index = KnowledgeIndex(
        chunk_segments(
            extract_segments("travel-policy.txt", policy), doc_id="d1", document="travel-policy.txt"
        )
    )
    spec = with_tools(make_spec(), "knowledge_search")
    spec["knowledge"]["enabled"] = True
    spec["llm"]["model"] = MODEL
    spec["agents"][0].update(role="Document Assistant", goal="Answer from the user's documents")
    spec["tasks"][0]["description"] = "Answer the user's question using the documents."
    sink = ListSink()

    result = run_agent(
        spec,
        "What is the nightly hotel cap in Copenhagen?",
        client=real_client,
        sink=sink,
        knowledge=index,
    )

    assert "180" in result["output"]
    calls = sink.of_type("tool_call")
    assert calls and calls[0]["tool"] == "knowledge_search"
    assert result["citations"] and result["citations"][0]["title"] == "travel-policy.txt"
    assert result["usage"]["measured"] and result["usage"]["total_tokens"] > 0
