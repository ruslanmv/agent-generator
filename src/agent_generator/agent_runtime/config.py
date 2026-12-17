"""Model connection settings for an exported agent.

Read from the environment (and a local ``.env`` file when present):

``AGENT_LLM_BASE_URL``  OpenAI-compatible endpoint, e.g. ``http://localhost:11434/v1``
``AGENT_LLM_API_KEY``   API key / bearer token (optional for local models)
``AGENT_LLM_MODEL``     Model id (defaults to the model in the specification)

For convenience the conventional names ``OPENAI_BASE_URL`` / ``OPENAI_API_KEY`` are read when
the ``AGENT_*`` ones are absent. There is no hidden default endpoint: if nothing is
configured the agent stops with an instruction instead of calling a service you did not
choose — except for the two providers whose address is unambiguous (``openai``, ``ollama``).
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping

from .executor import RunError
from .llm import ChatClient

_PROVIDER_DEFAULTS = {
    "openai": "https://api.openai.com/v1",
    "ollama": "http://localhost:11434/v1",
}


@dataclass(frozen=True)
class ModelSettings:
    base_url: str
    model: str
    api_key: str | None = None
    timeout: float = 120.0

    def client(self) -> ChatClient:
        return ChatClient(self.base_url, self.model, self.api_key, timeout=self.timeout)


def load_dotenv(path: str | Path = ".env") -> dict[str, str]:
    """Parse a simple ``KEY=VALUE`` file. Existing environment variables win."""
    file = Path(path)
    values: dict[str, str] = {}
    if not file.is_file():
        return values
    for raw in file.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip().removeprefix("export ").strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key:
            values[key] = value
    return values


def resolve_environment(dotenv_path: str | Path = ".env") -> dict[str, str]:
    merged = load_dotenv(dotenv_path)
    merged.update(os.environ)
    return merged


def model_settings(spec: Mapping[str, object], env: Mapping[str, str]) -> ModelSettings:
    llm = spec.get("llm") if isinstance(spec.get("llm"), dict) else {}
    assert isinstance(llm, dict)
    provider = str(llm.get("provider") or "").lower()
    base_url = (
        env.get("AGENT_LLM_BASE_URL")
        or env.get("OPENAI_BASE_URL")
        or env.get("OPENAI_API_BASE")
        or _PROVIDER_DEFAULTS.get(provider, "")
    )
    if not base_url:
        raise RunError(
            "model_not_configured",
            "No model endpoint is configured. Set AGENT_LLM_BASE_URL (and AGENT_LLM_API_KEY "
            "if your provider needs one) in the environment or in a .env file.",
        )
    model = env.get("AGENT_LLM_MODEL") or str(llm.get("model") or "")
    if not model:
        raise RunError("model_not_configured", "No model is configured. Set AGENT_LLM_MODEL.")
    api_key = env.get("AGENT_LLM_API_KEY") or env.get("OPENAI_API_KEY") or None
    timeout = float(env.get("AGENT_LLM_TIMEOUT") or 120)
    return ModelSettings(base_url=base_url, model=model, api_key=api_key, timeout=timeout)


__all__ = ["ModelSettings", "load_dotenv", "model_settings", "resolve_environment"]
