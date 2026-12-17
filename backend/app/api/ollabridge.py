"""OllaBridge: pair with a remote OllaBridge server (OllaBridge Cloud or self-hosted).

OllaBridge is an OpenAI-compatible gateway in front of local Ollama models, remote
nodes and the hosted OllaBridge Cloud. The user types the pairing code their
OllaBridge shows; this backend exchanges it at ``/device/pair-simple`` for a token,
server-side, so the web app never holds it. The token is stored encrypted and the
pairing becomes a **model connection** (kind ``ollabridge``) that agents run on like
on any other connection.

Endpoints (``/api/v1/ollabridge``) — the same verbs the demo Space serves:

- ``POST /pair``    exchange a pairing code for a token; optionally bind an agent
- ``GET  /status``  is this account paired, and against which server?
- ``POST /unpair``  forget a pairing and its token
- ``GET  /models``  models reachable through the paired (or configured) server

The pre-1.0 paths under ``/api/ollabridge`` (``/pair``, ``/status``,
``/status/{project_id}``, ``/unpair``, ``/models``) are kept and accept the old
``project_id`` field (a project is an agent).
"""

from __future__ import annotations

from typing import Annotated

import httpx
import structlog
from fastapi import APIRouter, Depends, Response
from pydantic import AliasChoices, BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.providers import MAX_CONNECTIONS, ConnectionOut
from app.api.providers import _out as connection_out
from app.db.models.platform import ProviderConnection
from app.db.models.project import Project
from app.db.models.user import User
from app.db.session import get_session
from app.errors import ApiError
from app.secrets import delete_scope, get_secrets_backend, provider_scope
from app.security.deps import get_current_user
from app.security.ratelimit import limiter
from app.services import agents as agent_service
from app.services import analytics, model_gateway
from app.settings import Settings, get_settings

router = APIRouter(prefix="/api/v1/ollabridge", tags=["ollabridge"])
legacy_router = APIRouter(prefix="/api/ollabridge", include_in_schema=False)
log = structlog.get_logger("ollabridge")

KIND = "ollabridge"

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_session)]
Config = Annotated[Settings, Depends(get_settings)]


class PairIn(BaseModel):
    code: str = Field(min_length=4, max_length=16, description="Pairing code shown by OllaBridge.")
    server_url: str | None = Field(
        default=None,
        max_length=512,
        description="OllaBridge server (cloud or self-hosted). Defaults to AG_OLLABRIDGE_URL.",
    )
    name: str = Field(default="OllaBridge", min_length=1, max_length=80)
    #: Bind this agent to the new connection (``project_id`` is the pre-1.0 name).
    agent_id: str | None = Field(
        default=None, validation_alias=AliasChoices("agent_id", "project_id")
    )


class PairOut(BaseModel):
    paired: bool = True
    server_url: str
    connection: ConnectionOut
    agent_id: str | None = None
    #: Pre-1.0 field: same value as ``agent_id``.
    project_id: str | None = None


class PairingStatusOut(BaseModel):
    paired: bool
    #: Server of the most recent pairing.
    server_url: str | None = None
    #: Server configured by the operator (AG_OLLABRIDGE_URL), if any.
    default_server_url: str | None = None
    connections: list[ConnectionOut] = []


class ProjectStatusOut(BaseModel):
    project_id: str
    paired: bool
    server_url: str | None


class UnpairIn(BaseModel):
    connection_id: str | None = None
    agent_id: str | None = Field(
        default=None, validation_alias=AliasChoices("agent_id", "project_id")
    )


class PairingModelsOut(BaseModel):
    models: list[str]
    server_url: str
    #: The pairing used, or null when the configured server was asked without a token.
    connection_id: str | None = None


def _server_root(base_url: str) -> str:
    return base_url.removesuffix("/v1")


def _not_ollabridge() -> ApiError:
    return ApiError(
        409, "not_an_ollabridge_connection", "That connection is not an OllaBridge pairing."
    )


async def _exchange(base_url: str, code: str) -> str:
    """Trade a pairing code for a token at the OllaBridge server."""
    url = f"{_server_root(base_url)}/device/pair-simple"
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            reply = await client.post(url, json={"code": code})
    except httpx.HTTPError as exc:
        raise ApiError(
            502, "ollabridge_unreachable", "Could not reach the OllaBridge server."
        ) from exc
    if reply.status_code == 404 or (reply.status_code == 400 and "expired" in reply.text.lower()):
        raise ApiError(
            400,
            "pairing_code_invalid",
            "That pairing code is unknown or has expired. Pair again on the device.",
        )
    if reply.status_code >= 400:
        log.warning("ollabridge.pair_failed", status=reply.status_code)
        raise ApiError(502, "ollabridge_failed", f"OllaBridge answered HTTP {reply.status_code}.")
    try:
        payload = reply.json()
    except ValueError as exc:
        raise ApiError(
            502, "ollabridge_failed", "OllaBridge returned an unreadable answer."
        ) from exc
    token = None
    if isinstance(payload, dict):
        token = payload.get("token") or payload.get("access_token")
    if not token:
        raise ApiError(502, "ollabridge_failed", "OllaBridge did not return a token.")
    return str(token)


async def _connections(session: AsyncSession, user: User) -> list[ProviderConnection]:
    rows = await model_gateway.list_connection_rows(session, user.id)
    return [row for row in rows if row.kind == KIND]


async def _status(session: AsyncSession, user: User, settings: Settings) -> PairingStatusOut:
    rows = await _connections(session, user)
    default = model_gateway.operator_ollabridge_url(settings)
    return PairingStatusOut(
        paired=bool(rows),
        server_url=_server_root(rows[-1].base_url) if rows else None,
        default_server_url=_server_root(default) if default else None,
        connections=[connection_out(row) for row in rows],
    )


async def _pair(body: PairIn, user: User, session: AsyncSession, settings: Settings) -> PairOut:
    limiter.check(f"ollabridge-pair:{user.id}", 10)
    if body.server_url:
        # A server the user names is checked like any other endpoint they supply.
        base_url = await model_gateway.validate_model_url(body.server_url)
    else:
        base_url = model_gateway.operator_ollabridge_url(settings) or ""
        if not base_url:
            raise ApiError(
                503,
                "ollabridge_not_configured",
                "No OllaBridge server is configured (set AG_OLLABRIDGE_URL) — "
                "enter the server address.",
            )
    agent: Project | None = None
    if body.agent_id:
        agent = await agent_service.get_agent(session, user, body.agent_id)
    token = await _exchange(base_url, body.code)

    # Pairing the same server again refreshes its token instead of piling up connections.
    existing = await model_gateway.list_connection_rows(session, user.id)
    row = next((r for r in existing if r.kind == KIND and r.base_url == base_url), None)
    if row is None:
        if len(existing) >= MAX_CONNECTIONS:
            raise ApiError(
                409,
                "connection_limit_reached",
                f"You can keep up to {MAX_CONNECTIONS} connections.",
            )
        row = ProviderConnection(
            owner_id=user.id, name=body.name.strip(), kind=KIND, base_url=base_url, has_key=True
        )
        session.add(row)
        analytics.record(session, "connection_created", user.id, {"kind": KIND})
    row.has_key = True
    row.last_test = None
    await session.flush()
    if agent is not None:
        agent.connection_id = row.id
    await session.commit()  # before the secrets backend writes on its own connection
    await get_secrets_backend().put(provider_scope(row.id), model_gateway.API_KEY_NAME, token)
    agent_id = agent.id if agent else None
    return PairOut(
        server_url=_server_root(base_url),
        connection=connection_out(row),
        agent_id=agent_id,
        project_id=agent_id,
    )


async def _drop(session: AsyncSession, user: User, rows: list[ProviderConnection]) -> None:
    ids = [row.id for row in rows]
    if not ids:
        return
    await session.execute(
        update(Project)
        .where(Project.owner_id == user.id, Project.connection_id.in_(ids))
        .values(connection_id=None)
    )
    for row in rows:
        await session.delete(row)
    await session.commit()  # before the secrets backend writes on its own connection
    for connection_id in ids:
        await delete_scope(provider_scope(connection_id))


async def _unpair(body: UnpairIn | None, user: User, session: AsyncSession) -> None:
    """Forget one pairing (by connection or agent), or every pairing when none is named."""
    if body is not None and body.connection_id:
        row = await model_gateway.get_connection_row(session, user.id, body.connection_id)
        if row.kind != KIND:
            raise _not_ollabridge()
        await _drop(session, user, [row])
        return
    if body is not None and body.agent_id:
        agent = await agent_service.get_agent(session, user, body.agent_id)
        bound = None
        if agent.connection_id:
            bound = await session.get(ProviderConnection, agent.connection_id)
        if bound is None or bound.owner_id != user.id or bound.kind != KIND:
            return  # nothing paired: unpairing is idempotent
        shared = (
            await session.execute(
                select(Project.id)
                .where(Project.connection_id == bound.id, Project.id != agent.id)
                .limit(1)
            )
        ).first()
        if shared is None:
            await _drop(session, user, [bound])
        else:  # other agents still use this pairing: only unbind this one
            agent.connection_id = None
            await session.flush()
        return
    await _drop(session, user, await _connections(session, user))


async def _models(
    connection_id: str | None, user: User, session: AsyncSession, settings: Settings
) -> PairingModelsOut:
    row: ProviderConnection | None
    if connection_id:
        row = await model_gateway.get_connection_row(session, user.id, connection_id)
        if row.kind != KIND:
            raise _not_ollabridge()
    else:
        rows = await _connections(session, user)
        row = rows[-1] if rows else None
    if row is not None:
        connection = await model_gateway.resolve_connection(session, user.id, row.id)
    else:
        # Not paired: ask the operator's configured server without a token (public tiers answer).
        base_url = model_gateway.operator_ollabridge_url(settings)
        if not base_url:
            raise ApiError(
                409,
                "ollabridge_not_paired",
                "Pair with an OllaBridge server first to list its models.",
            )
        connection = model_gateway.ResolvedConnection(
            id="", kind=KIND, name="OllaBridge", base_url=base_url, api_key=None
        )
    return PairingModelsOut(
        models=await model_gateway.list_models(connection),
        server_url=_server_root(connection.base_url),
        connection_id=row.id if row is not None else None,
    )


# ── /api/v1/ollabridge ───────────────────────────────────────────────


@router.post("/pair", response_model=PairOut, status_code=201)
async def pair(body: PairIn, user: CurrentUser, session: Db, settings: Config) -> PairOut:
    """Exchange an OllaBridge pairing code and save the result as a model connection."""
    return await _pair(body, user, session, settings)


@router.get("/status", response_model=PairingStatusOut)
async def status(user: CurrentUser, session: Db, settings: Config) -> PairingStatusOut:
    """Whether this account is paired, and against which server."""
    return await _status(session, user, settings)


@router.post("/unpair", response_model=PairingStatusOut)
async def unpair(
    user: CurrentUser, session: Db, settings: Config, body: UnpairIn | None = None
) -> PairingStatusOut:
    """Forget a pairing and delete its token. With no body, every pairing of this account."""
    await _unpair(body, user, session)
    return await _status(session, user, settings)


@router.get("/models", response_model=PairingModelsOut)
async def models(
    user: CurrentUser, session: Db, settings: Config, connection_id: str | None = None
) -> PairingModelsOut:
    """Models reachable through the paired (or configured) OllaBridge server."""
    return await _models(connection_id, user, session, settings)


# ── pre-1.0 paths ────────────────────────────────────────────────────


@legacy_router.post("/pair", response_model=PairOut)
async def legacy_pair(body: PairIn, user: CurrentUser, session: Db, settings: Config) -> PairOut:
    return await _pair(body, user, session, settings)


@legacy_router.get("/status", response_model=PairingStatusOut)
async def legacy_status(user: CurrentUser, session: Db, settings: Config) -> PairingStatusOut:
    return await _status(session, user, settings)


@legacy_router.get("/status/{project_id}", response_model=ProjectStatusOut)
async def legacy_project_status(
    project_id: str, user: CurrentUser, session: Db
) -> ProjectStatusOut:
    agent = await agent_service.get_agent(session, user, project_id)
    row = None
    if agent.connection_id:
        row = await session.get(ProviderConnection, agent.connection_id)
    if row is None or row.owner_id != user.id or row.kind != KIND:
        return ProjectStatusOut(project_id=project_id, paired=False, server_url=None)
    return ProjectStatusOut(
        project_id=project_id, paired=True, server_url=_server_root(row.base_url)
    )


@legacy_router.post("/unpair", response_model=None)
async def legacy_unpair(
    user: CurrentUser, session: Db, settings: Config, body: UnpairIn | None = None
) -> Response | PairingStatusOut:
    await _unpair(body, user, session)
    if body is not None and body.agent_id:
        return Response(status_code=204)  # the project-scoped call answered 204 before 1.0
    return await _status(session, user, settings)


@legacy_router.get("/models", response_model=PairingModelsOut)
async def legacy_models(
    user: CurrentUser, session: Db, settings: Config, connection_id: str | None = None
) -> PairingModelsOut:
    return await _models(connection_id, user, session, settings)
