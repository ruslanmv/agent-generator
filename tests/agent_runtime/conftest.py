"""Fixtures for runtime tests.

``model`` is the scripted model server — a deterministic TEST DOUBLE (see
``agent_generator.testing.scripted_model``). Tests that use it verify runtime behaviour, not
model quality. Tests against a real model live in ``test_real_model.py`` and are skipped
unless a model is reachable.
"""

from __future__ import annotations

from typing import Any

import pytest

from agent_generator.agent_runtime.llm import ChatClient
from agent_generator.testing.scripted_model import MODEL_ID, ScriptedModel


@pytest.fixture
def model():
    with ScriptedModel() as server:
        yield server


@pytest.fixture
def client(model: ScriptedModel) -> ChatClient:
    return ChatClient(model.base_url, MODEL_ID, max_retries=1, retry_backoff=0.01)


def make_spec(**overrides: Any) -> dict[str, Any]:
    """A minimal runnable specification as plain JSON."""
    spec: dict[str, Any] = {
        "name": "test-agent",
        "description": "Test agent",
        "framework": "langgraph",
        "llm": {"provider": "openai", "model": MODEL_ID, "temperature": 0.0, "max_tokens": 256},
        "instructions": "Be brief.",
        "agents": [
            {"id": "assistant", "role": "Assistant", "goal": "Help", "backstory": "", "tools": []}
        ],
        "tasks": [
            {
                "id": "respond",
                "description": "Respond to the user.",
                "agent_id": "assistant",
                "expected_output": "An answer",
                "depends_on": [],
            }
        ],
        "tools": [],
        "knowledge": {"enabled": False, "top_k": 4},
        "memory": {"conversation": True, "max_turns": 20},
        "permissions": {"network": False, "external_write": False, "require_approval": []},
        "limits": {"max_steps": 4, "max_tool_calls": 6, "timeout_seconds": 60},
    }
    spec.update(overrides)
    return spec


def with_tools(spec: dict[str, Any], *templates: str) -> dict[str, Any]:
    spec["tools"] = [{"id": t, "template": t, "inputs": {}} for t in templates]
    spec["agents"][0]["tools"] = list(templates)
    return spec
