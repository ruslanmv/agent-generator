"""Model connections: resolving which endpoint an agent uses, and diagnosing endpoints.

Three ways to get a model, all OpenAI-compatible:

* **managed** — an endpoint the operator configured (``AG_MANAGED_LLM_*``).
* **api_key** — the user's own endpoint and key.
* **local** — a model on the user's machine or network (Ollama and similar). Only
  allowed when private addresses are permitted (``AG_ALLOW_PRIVATE_MODEL_URLS``).

Nothing here substitutes one model for another: the agent's specification names the
model, and a missing model is an error.
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass
from typing import Any

from agent_generator.agent_runtime import llm as llm_errors
from agent_generator.agent_runtime.llm import ChatClient, LLMError, normalize_base_url
from agent_generator.agent_runtime.tools.base import ToolError
from agent_generator.agent_runtime.tools.web import check_url
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import utcnow
from app.db.models.platform import ProviderConnection
from app.errors import ApiError
from app.secrets import get_secrets_backend, provider_scope
from app.settings import Settings, get_settings

MANAGED_ID = "managed"
API_KEY_NAME = "API_KEY"
#: Reply budget for the diagnostic requests. Reasoning models (gpt-oss, GLM, Qwen3 behind
#: a gateway) think before they answer; with 16 tokens they returned an empty reply and a
#: working model was reported as broken. Models stop after the one-word answer anyway.
DIAGNOSTIC_MAX_TOKENS = 512

_ECHO_TOOL = {
    "type": "function",
    "function": {
        "name": "report_status",
        "description": "Report a status word.",
        "parameters": {
            "type": "object",
            "properties": {"status": {"type": "string", "description": "A single word."}},
            "required": ["status"],
        },
    },
}


@dataclass(frozen=True)
class ResolvedConnection:
    id: str
    kind: str
    name: str
    base_url: str
    api_key: str | None

    def client(self, model: str, *, timeout: float | None = None) -> ChatClient:
        return ChatClient(
            self.base_url,
            model,
            self.api_key,
            timeout=timeout or get_settings().model_request_timeout_seconds,
        )


def _check_url_blocking(base_url: str, allow_private: bool) -> str:
    try:
        normalized = str(normalize_base_url(base_url))
    except LLMError as exc:
        raise ApiError(422, "provider_url_invalid", exc.message) from exc
    env = {"AGENT_ALLOW_PRIVATE_NETWORK": "1"} if allow_private else {}
    try:
        check_url(normalized, env)
    except ToolError as exc:
        message = str(exc)
        if "private or local" in message:
            message = (
                "That address is on a private or local network. This server only connects "
                "to public model endpoints."
            )
        raise ApiError(422, "provider_url_not_allowed", message) from exc
    return normalized


async def validate_model_url(base_url: str, settings: Settings | None = None) -> str:
    """Normalise a user-supplied endpoint and refuse addresses the server must not call."""
    settings = settings or get_settings()
    return await asyncio.to_thread(
        _check_url_blocking, base_url, settings.private_model_urls_allowed
    )


def managed_connection(settings: Settings) -> ResolvedConnection | None:
    if not settings.managed_llm_enabled:
        return None
    return ResolvedConnection(
        id=MANAGED_ID,
        kind="managed",
        name=settings.managed_llm_name,
        base_url=normalize_base_url(str(settings.managed_llm_base_url)),
        api_key=settings.managed_llm_api_key,
    )


def operator_ollabridge_url(settings: Settings) -> str | None:
    """The OllaBridge endpoint the operator configured (AG_OLLABRIDGE_URL), normalised."""
    if settings.ollabridge_url is None:
        return None
    return str(normalize_base_url(str(settings.ollabridge_url)))


async def get_connection_row(
    session: AsyncSession, owner_id: str, connection_id: str
) -> ProviderConnection:
    row = await session.get(ProviderConnection, connection_id)
    if row is None or row.owner_id != owner_id:
        raise ApiError(404, "connection_not_found", "That model connection does not exist.")
    return row


async def resolve_connection(
    session: AsyncSession, owner_id: str, connection_id: str | None
) -> ResolvedConnection:
    """Turn an agent's connection id into an endpoint + credential, or explain why not."""
    settings = get_settings()
    if not connection_id:
        raise ApiError(
            409,
            "model_not_configured",
            "This agent has no model connection. Choose one in the agent's settings.",
        )
    if connection_id == MANAGED_ID:
        managed = managed_connection(settings)
        if managed is None:
            raise ApiError(
                409,
                "model_not_configured",
                "Managed models are not available on this server. Choose another connection.",
            )
        return managed
    row = await get_connection_row(session, owner_id, connection_id)
    if row.kind == "ollabridge" and row.base_url == operator_ollabridge_url(settings):
        base_url = row.base_url  # the operator's own OllaBridge server, trusted like managed
    elif row.kind == "huggingface" and row.base_url == str(
        normalize_base_url(settings.hf_inference_base_url)
    ):
        base_url = row.base_url  # the operator-configured Inference Providers router
    else:
        # Re-validated on every use: the address may have changed since it was saved.
        base_url = await validate_model_url(row.base_url, settings)
    api_key = None
    if row.has_key:
        api_key = await get_secrets_backend().get(provider_scope(row.id), API_KEY_NAME)
    return ResolvedConnection(
        id=row.id, kind=row.kind, name=row.name, base_url=base_url, api_key=api_key
    )


async def list_connection_rows(session: AsyncSession, owner_id: str) -> list[ProviderConnection]:
    stmt = (
        select(ProviderConnection)
        .where(ProviderConnection.owner_id == owner_id)
        .order_by(ProviderConnection.created_at)
    )
    return list((await session.execute(stmt)).scalars().all())


# ── diagnostics ──────────────────────────────────────────────────────


def _check(
    check_id: str, label: str, status: str, detail: str, started: float | None = None
) -> dict[str, Any]:
    item: dict[str, Any] = {"id": check_id, "label": label, "status": status, "detail": detail}
    if started is not None:
        item["latency_ms"] = round((time.monotonic() - started) * 1000)
    return item


def _skipped(check_id: str, label: str, why: str) -> dict[str, Any]:
    return _check(check_id, label, "skipped", why)


def diagnose_blocking(
    base_url: str, api_key: str | None, model: str | None, timeout: float
) -> dict[str, Any]:
    """Run the connection checks against a real endpoint. Every result is measured."""
    checks: list[dict[str, Any]] = []
    models: list[str] = []
    probe = ChatClient(base_url, model or "", api_key, timeout=min(timeout, 30), max_retries=0)

    started = time.monotonic()
    listed = False
    list_error = ""
    reachable = True
    authenticated: bool | None = None
    try:
        models = probe.list_models()
        listed = True
        authenticated = True
        checks.append(_check("connection", "Connection", "pass", "The endpoint answered.", started))
    except LLMError as exc:
        if exc.code in (llm_errors.ERROR_UNREACHABLE, llm_errors.ERROR_TIMEOUT):
            reachable = False
            checks.append(_check("connection", "Connection", "fail", exc.message, started))
        else:
            checks.append(
                _check("connection", "Connection", "pass", "The endpoint answered.", started)
            )
            if exc.code == llm_errors.ERROR_AUTH:
                authenticated = False
            list_error = exc.message

    labels = {
        "authentication": "Authentication",
        "models": "Model list",
        "compatibility": "Chat compatibility",
        "streaming": "Streaming",
        "tool_calling": "Tool calling",
    }
    if not reachable:
        for key, label in labels.items():
            checks.append(_skipped(key, label, "Skipped because the endpoint is unreachable."))
        return _report(checks, models, model)

    if authenticated is False:
        checks.append(
            _check(
                "authentication", labels["authentication"], "fail", "The credentials were rejected."
            )
        )
        for key in ("models", "compatibility", "streaming", "tool_calling"):
            checks.append(_skipped(key, labels[key], "Skipped because authentication failed."))
        return _report(checks, models, model)

    if listed:
        checks.append(
            _check(
                "authentication",
                labels["authentication"],
                "pass",
                "Credentials accepted." if api_key else "No credentials needed.",
            )
        )
        if not models:
            checks.append(
                _check("models", labels["models"], "warn", "The endpoint lists no models.")
            )
        elif model and model not in models:
            checks.append(
                _check(
                    "models",
                    labels["models"],
                    "fail",
                    f"'{model}' is not offered here. {len(models)} other model(s) are available.",
                )
            )
        else:
            checks.append(
                _check("models", labels["models"], "pass", f"{len(models)} model(s) available.")
            )
    else:
        checks.append(
            _check(
                "models",
                labels["models"],
                "warn",
                f"The endpoint does not list its models ({list_error}). "
                "Enter the model id by hand.",
            )
        )

    if not model:
        why = "Choose a model to test chat, streaming and tool calling."
        if authenticated is None:
            checks.insert(1, _skipped("authentication", labels["authentication"], why))
        for key in ("compatibility", "streaming", "tool_calling"):
            checks.append(_skipped(key, labels[key], why))
        return _report(checks, models, model)

    client = ChatClient(base_url, model, api_key, timeout=timeout, max_retries=0)
    question = [{"role": "user", "content": "Reply with the single word: ready"}]

    started = time.monotonic()
    chat_ok = False
    try:
        reply = client.chat(question, max_tokens=DIAGNOSTIC_MAX_TOKENS, stream=False)
        chat_ok = bool(reply.content.strip())
        detail = "The model answered." if chat_ok else "The model returned an empty reply."
        checks.append(
            _check(
                "compatibility",
                labels["compatibility"],
                "pass" if chat_ok else "fail",
                detail,
                started,
            )
        )
        if authenticated is None:
            checks.insert(
                1,
                _check("authentication", labels["authentication"], "pass", "Credentials accepted."),
            )
    except LLMError as exc:
        checks.append(
            _check("compatibility", labels["compatibility"], "fail", exc.message, started)
        )
        if authenticated is None:
            status = "fail" if exc.code == llm_errors.ERROR_AUTH else "skipped"
            detail = (
                "The credentials were rejected."
                if status == "fail"
                else "Could not be determined because the chat request failed."
            )
            checks.insert(1, _check("authentication", labels["authentication"], status, detail))

    if not chat_ok:
        for key in ("streaming", "tool_calling"):
            checks.append(_skipped(key, labels[key], "Skipped because the chat request failed."))
        return _report(checks, models, model)

    started = time.monotonic()
    pieces: list[str] = []
    try:
        streamed = client.chat(
            question, max_tokens=DIAGNOSTIC_MAX_TOKENS, stream=True, on_token=pieces.append
        )
        if pieces:
            usage = (
                "reported"
                if streamed.usage.measured
                else "not reported (token counts will be unavailable)"
            )
            checks.append(
                _check(
                    "streaming",
                    labels["streaming"],
                    "pass",
                    f"Streaming works; token usage is {usage}.",
                    started,
                )
            )
        else:
            checks.append(
                _check(
                    "streaming",
                    labels["streaming"],
                    "fail",
                    "No streamed text was received.",
                    started,
                )
            )
    except LLMError as exc:
        checks.append(_check("streaming", labels["streaming"], "fail", exc.message, started))

    started = time.monotonic()
    try:
        called = client.chat(
            [{"role": "user", "content": "Call the report_status tool with status 'ok'."}],
            tools=[_ECHO_TOOL],
            max_tokens=DIAGNOSTIC_MAX_TOKENS,
            stream=False,
        )
        if any(call.name == "report_status" for call in called.tool_calls):
            checks.append(
                _check(
                    "tool_calling",
                    labels["tool_calling"],
                    "pass",
                    "The model called a tool.",
                    started,
                )
            )
        else:
            checks.append(
                _check(
                    "tool_calling",
                    labels["tool_calling"],
                    "warn",
                    "The model answered in text instead of calling the tool. Agents with tools "
                    "may be unreliable on this model.",
                    started,
                )
            )
    except LLMError as exc:
        if exc.code == llm_errors.ERROR_TOOLS_UNSUPPORTED:
            detail = (
                "This model has no native tool calling. Agents fall back to prompted tool "
                "calls, which is less reliable."
            )
            checks.append(_check("tool_calling", labels["tool_calling"], "warn", detail, started))
        else:
            checks.append(
                _check("tool_calling", labels["tool_calling"], "fail", exc.message, started)
            )
    return _report(checks, models, model)


def _report(checks: list[dict[str, Any]], models: list[str], model: str | None) -> dict[str, Any]:
    required = ("connection", "authentication", "compatibility")
    by_id = {c["id"]: c["status"] for c in checks}
    ok = all(by_id.get(key) == "pass" for key in required)
    return {
        "ok": ok,
        "model": model,
        "checks": checks,
        "models": models[:500],
        "tested_at": utcnow().isoformat(timespec="seconds") + "Z",
    }


async def diagnose(base_url: str, api_key: str | None, model: str | None) -> dict[str, Any]:
    settings = get_settings()
    return await asyncio.to_thread(
        diagnose_blocking, base_url, api_key, model, float(settings.model_request_timeout_seconds)
    )


async def list_models(connection: ResolvedConnection) -> list[str]:
    settings = get_settings()
    if connection.kind == "managed":
        return list(settings.managed_llm_models)
    client = ChatClient(connection.base_url, "", connection.api_key, timeout=20, max_retries=0)
    try:
        return await asyncio.to_thread(client.list_models)
    except LLMError as exc:
        raise ApiError(502, exc.code, exc.message) from exc
