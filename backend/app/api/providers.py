"""Model connections and their diagnostics.

A connection is an OpenAI-compatible endpoint: the operator's managed endpoint, the
user's own endpoint + API key, a local model (Ollama and similar), an OllaBridge pairing,
or Hugging Face Inference Providers connected through Hugging Face (kind ``huggingface``,
see ``app.services.hf_models``). Keys are stored in the secrets backend and never returned.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

import structlog
from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.platform import ProviderConnection
from app.db.models.project import Project
from app.db.models.user import User
from app.db.session import get_session
from app.errors import ApiError
from app.secrets import delete_scope, get_secrets_backend, provider_scope
from app.security.deps import get_current_user
from app.security.ratelimit import limiter
from app.services import analytics, hf_models, model_gateway
from app.settings import Settings, get_settings

router = APIRouter(prefix="/api/v1/providers", tags=["providers"])
log = structlog.get_logger("providers")

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_session)]
MAX_CONNECTIONS = 20


class CheckOut(BaseModel):
    id: Literal[
        "connection", "authentication", "models", "compatibility", "streaming", "tool_calling"
    ]
    label: str
    status: Literal["pass", "fail", "warn", "skipped"]
    detail: str
    latency_ms: int | None = None


class DiagnosticsOut(BaseModel):
    #: True when the endpoint can run agents (connection, authentication and chat all pass).
    ok: bool
    model: str | None
    checks: list[CheckOut]
    models: list[str]
    tested_at: str


class ConnectionOut(BaseModel):
    id: str
    name: str
    kind: Literal["managed", "api_key", "local", "ollabridge", "huggingface"]
    base_url: str | None
    default_model: str | None
    has_key: bool
    editable: bool
    last_test: DiagnosticsOut | None
    #: Models offered by a managed connection (others are listed on request).
    models: list[str] = []


class ProvidersOut(BaseModel):
    connections: list[ConnectionOut]
    managed_available: bool
    #: Whether this server may connect to models on private/local addresses.
    local_allowed: bool
    ollabridge_available: bool
    #: "Connect Hugging Face models" is offered (the OAuth app grants ``inference-api``).
    huggingface_models_available: bool = False
    #: The Inference Providers router, for adding it by hand with your own token.
    huggingface_router_url: str
    #: Recommended Hugging Face models (listed first when the router offers them).
    huggingface_recommended: list[str] = []


class ConnectionIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    kind: Literal["api_key", "local"] = "api_key"
    base_url: str = Field(min_length=8, max_length=512, description="OpenAI-compatible endpoint.")
    api_key: str | None = Field(default=None, max_length=4096)
    default_model: str | None = Field(default=None, max_length=128)


class ConnectionPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    base_url: str | None = Field(default=None, min_length=8, max_length=512)
    api_key: str | None = Field(
        default=None, max_length=4096, description="Empty string removes the key."
    )
    default_model: str | None = Field(default=None, max_length=128)


class TestIn(BaseModel):
    connection_id: str | None = Field(default=None, description="Test a saved connection…")
    base_url: str | None = Field(
        default=None, max_length=512, description="…or an endpoint before saving it."
    )
    api_key: str | None = Field(default=None, max_length=4096)
    model: str | None = Field(default=None, max_length=128)


class ModelsOut(BaseModel):
    models: list[str]


def _out(row: ProviderConnection) -> ConnectionOut:
    return ConnectionOut(
        id=row.id,
        name=row.name,
        kind=row.kind,  # type: ignore[arg-type]
        base_url=row.base_url,
        default_model=row.default_model,
        has_key=row.has_key,
        # A Hugging Face connection changes only by reconnecting (or is deleted).
        editable=row.kind != hf_models.KIND,
        last_test=DiagnosticsOut(**row.last_test) if row.last_test else None,
    )


def _managed_out(settings: Settings) -> ConnectionOut | None:
    managed = model_gateway.managed_connection(settings)
    if managed is None:
        return None
    return ConnectionOut(
        id=managed.id,
        name=managed.name,
        kind="managed",
        base_url=None,  # the operator's endpoint is not disclosed to users
        default_model=settings.managed_llm_models[0],
        has_key=bool(managed.api_key),
        editable=False,
        last_test=None,
        models=list(settings.managed_llm_models),
    )


@router.get("", response_model=ProvidersOut)
async def list_connections(
    user: CurrentUser, session: Db, settings: Annotated[Settings, Depends(get_settings)]
) -> ProvidersOut:
    connections = [_out(row) for row in await model_gateway.list_connection_rows(session, user.id)]
    managed = _managed_out(settings)
    if managed is not None:
        connections.insert(0, managed)
    return ProvidersOut(
        connections=connections,
        managed_available=managed is not None,
        local_allowed=settings.private_model_urls_allowed,
        ollabridge_available=settings.ollabridge_url is not None,
        huggingface_models_available=settings.huggingface_models_enabled,
        huggingface_router_url=hf_models.router_url(settings),
        huggingface_recommended=list(settings.hf_inference_models),
    )


@router.post("", response_model=ConnectionOut, status_code=201)
async def create_connection(body: ConnectionIn, user: CurrentUser, session: Db) -> ConnectionOut:
    existing = await model_gateway.list_connection_rows(session, user.id)
    if len(existing) >= MAX_CONNECTIONS:
        raise ApiError(
            409, "connection_limit_reached", f"You can keep up to {MAX_CONNECTIONS} connections."
        )
    base_url = await model_gateway.validate_model_url(body.base_url)
    row = ProviderConnection(
        owner_id=user.id,
        name=body.name.strip(),
        kind=body.kind,
        base_url=base_url,
        default_model=(body.default_model or "").strip() or None,
        has_key=bool(body.api_key),
    )
    session.add(row)
    await session.flush()
    if body.api_key:
        await session.commit()
        await get_secrets_backend().put(
            provider_scope(row.id), model_gateway.API_KEY_NAME, body.api_key
        )
    analytics.record(session, "connection_created", user.id, {"kind": body.kind})
    return _out(row)


@router.patch("/{connection_id}", response_model=ConnectionOut)
async def update_connection(
    connection_id: str, body: ConnectionPatch, user: CurrentUser, session: Db
) -> ConnectionOut:
    row = await model_gateway.get_connection_row(session, user.id, connection_id)
    if row.kind == hf_models.KIND and (body.base_url is not None or body.api_key is not None):
        raise ApiError(
            409,
            "connection_managed_by_huggingface",
            "This connection's address and access come from Hugging Face. "
            "Reconnect Hugging Face to renew it, or delete the connection.",
        )
    if body.name is not None:
        row.name = body.name.strip()
    if body.base_url is not None:
        row.base_url = await model_gateway.validate_model_url(body.base_url)
        row.last_test = None
    if body.default_model is not None:
        row.default_model = body.default_model.strip() or None
    if body.api_key is not None:
        await session.commit()  # before the secrets backend writes on its own connection
        backend = get_secrets_backend()
        if body.api_key:
            await backend.put(provider_scope(row.id), model_gateway.API_KEY_NAME, body.api_key)
        else:
            await backend.delete(provider_scope(row.id), model_gateway.API_KEY_NAME)
        row.has_key = bool(body.api_key)
        row.last_test = None
    await session.flush()
    return _out(row)


@router.delete("/{connection_id}", status_code=204, response_class=Response)
async def delete_connection(connection_id: str, user: CurrentUser, session: Db) -> Response:
    """Delete the connection and its key. Agents that used it need a new connection."""
    row = await model_gateway.get_connection_row(session, user.id, connection_id)
    await session.execute(
        update(Project)
        .where(Project.owner_id == user.id, Project.connection_id == row.id)
        .values(connection_id=None)
    )
    await session.delete(row)
    await session.commit()  # before the secrets backend writes on its own connection
    await delete_scope(provider_scope(connection_id))
    return Response(status_code=204)


@router.get("/{connection_id}/models", response_model=ModelsOut)
async def list_models(connection_id: str, user: CurrentUser, session: Db) -> ModelsOut:
    """Ask the endpoint which models it offers (Hugging Face: recommended ones first)."""
    connection = await model_gateway.resolve_connection(session, user.id, connection_id)
    models = await model_gateway.list_models(connection)
    settings = get_settings()
    if connection.kind == hf_models.KIND or hf_models.is_router(connection.base_url, settings):
        models = hf_models.rank_models(models, settings)
    return ModelsOut(models=models)


@router.post("/test", response_model=DiagnosticsOut)
async def test_connection(body: TestIn, user: CurrentUser, session: Db) -> DiagnosticsOut:
    """Run live diagnostics: connection, authentication, model list, chat, streaming, tool calling.

    Every check talks to the real endpoint; nothing is assumed.
    """
    limiter.check(f"provider-test:{user.id}", 12)
    if body.connection_id:
        connection = await model_gateway.resolve_connection(session, user.id, body.connection_id)
        base_url, api_key = connection.base_url, connection.api_key
        if body.api_key:
            api_key = body.api_key
    elif body.base_url:
        base_url = await model_gateway.validate_model_url(body.base_url)
        api_key = body.api_key or None
    else:
        raise ApiError(
            422, "connection_required", "Send a connection id or an endpoint URL to test."
        )
    report: dict[str, Any] = await model_gateway.diagnose(
        base_url, api_key, (body.model or "").strip() or None
    )
    settings = get_settings()
    if hf_models.is_router(base_url, settings):
        report["models"] = hf_models.rank_models(report["models"], settings)
    if body.connection_id and body.connection_id != model_gateway.MANAGED_ID:
        row = await model_gateway.get_connection_row(session, user.id, body.connection_id)
        row.last_test = {**report, "models": report["models"][:50]}
    return DiagnosticsOut(**report)
