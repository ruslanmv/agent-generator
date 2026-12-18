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
- ``GET  /local``   look for a self-hosted gateway (default: this computer) and say what it needs
- ``POST /local``   connect a self-hosted gateway: nothing when it trusts this computer, else a
  pairing code from its dashboard or one of its API keys

Two pairing protocols exist. OllaBridge Cloud exchanges codes at ``/device/pair-simple``; a
self-hosted gateway (``ollabridge start``) publishes ``/pair/info`` and exchanges codes at
``/pair``. The server is asked which one it is before a code is sent.

The pre-1.0 paths under ``/api/ollabridge`` (``/pair``, ``/status``,
``/status/{project_id}``, ``/unpair``, ``/models``) are kept and accept the old
``project_id`` field (a project is an agent).
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

import httpx
import structlog
from fastapi import APIRouter, Depends, Query, Response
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
#: The gateway's default address on this computer. 127.0.0.1 rather than localhost: on
#: Windows, localhost tries IPv6 first, which stalls every request to a gateway running in
#: WSL by the TCP connect timeout (about 21 seconds).
LOCAL_SERVER_URL = "http://127.0.0.1:11435"
#: The device name this platform gives itself when it pairs with a self-hosted gateway.
DEVICE_LABEL = "Agent Generator"
Needs = Literal["nothing", "pairing_code", "api_key"]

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


class GatewayOut(BaseModel):
    """A self-hosted OllaBridge gateway, as this server sees it."""

    server_url: str
    auth_mode: str
    #: What connecting needs: nothing (the gateway trusts requests from this computer), a
    #: pairing code from its dashboard, or one of its API keys.
    needs: Needs
    #: Models the gateway lists for this server (empty until a credential is given).
    models: list[str] = []


class LocalIn(BaseModel):
    server_url: str = Field(
        default=LOCAL_SERVER_URL,
        min_length=8,
        max_length=512,
        description="The OllaBridge gateway on this computer or network.",
    )
    name: str = Field(default="OllaBridge (local)", min_length=1, max_length=80)
    code: str | None = Field(
        default=None,
        min_length=4,
        max_length=16,
        description="Pairing code from the gateway's dashboard, when it requires pairing.",
    )
    api_key: str | None = Field(
        default=None,
        min_length=1,
        max_length=4096,
        description="One of the gateway's API keys, when it requires one.",
    )
    agent_id: str | None = None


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


def _unreachable() -> ApiError:
    return ApiError(502, "ollabridge_unreachable", "Could not reach the OllaBridge server.")


def _not_a_gateway() -> ApiError:
    return ApiError(
        422,
        "not_an_ollabridge_gateway",
        "No OllaBridge gateway answers at that address. Check that OllaBridge is running "
        "(ollabridge start) and that the address and port are right.",
    )


async def _gateway_info(root: str) -> dict[str, Any] | None:
    """A self-hosted gateway's public ``/pair/info``; None when the server is not one."""
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            reply = await client.get(f"{root}/pair/info")
    except httpx.HTTPError as exc:
        raise _unreachable() from exc
    if reply.status_code != 200:
        return None
    try:
        payload = reply.json()
    except ValueError:
        return None  # e.g. a web page: not a gateway
    if not isinstance(payload, dict) or not isinstance(payload.get("auth_mode"), str):
        return None
    return payload


def _needs(info: dict[str, Any]) -> Needs:
    if info.get("local_trust") is True:
        return "nothing"
    if info.get("pairing_enabled") is True or info.get("pairing") is True:
        return "pairing_code"
    return "api_key"


def _token_from(reply: httpx.Response) -> str:
    try:
        payload = reply.json()
    except ValueError as exc:
        raise ApiError(
            502, "ollabridge_failed", "OllaBridge returned an unreadable answer."
        ) from exc
    token = None
    if isinstance(payload, dict) and payload.get("ok") is not False:
        token = payload.get("token") or payload.get("access_token")
    if not token:
        raise ApiError(502, "ollabridge_failed", "OllaBridge did not return a token.")
    return str(token)


async def _exchange_with_gateway(root: str, code: str) -> str:
    """Trade a pairing code for a device token at a self-hosted gateway (``POST /pair``)."""
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            reply = await client.post(f"{root}/pair", json={"code": code, "label": DEVICE_LABEL})
    except httpx.HTTPError as exc:
        raise _unreachable() from exc
    if reply.status_code in (400, 401, 403, 404):
        raise ApiError(
            400,
            "pairing_code_invalid",
            "That pairing code is unknown or has expired. Generate a new one in the "
            "OllaBridge dashboard.",
        )
    if reply.status_code >= 400:
        log.warning("ollabridge.pair_failed", status=reply.status_code)
        raise ApiError(502, "ollabridge_failed", f"OllaBridge answered HTTP {reply.status_code}.")
    return _token_from(reply)


async def _exchange(base_url: str, code: str) -> str:
    """Trade a pairing code for a token, in the protocol the server speaks."""
    root = _server_root(base_url)
    if await _gateway_info(root) is not None:
        return await _exchange_with_gateway(root, code)
    url = f"{root}/device/pair-simple"
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            reply = await client.post(url, json={"code": code})
    except httpx.HTTPError as exc:
        raise _unreachable() from exc
    if reply.status_code == 404 or (reply.status_code == 400 and "expired" in reply.text.lower()):
        raise ApiError(
            400,
            "pairing_code_invalid",
            "That pairing code is unknown or has expired. Pair again on the device.",
        )
    if reply.status_code >= 400:
        log.warning("ollabridge.pair_failed", status=reply.status_code)
        raise ApiError(502, "ollabridge_failed", f"OllaBridge answered HTTP {reply.status_code}.")
    return _token_from(reply)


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
    row = await _save(session, user, base_url=base_url, name=body.name, token=token, agent=agent)
    return _paired(base_url, row, agent)


async def _save(
    session: AsyncSession,
    user: User,
    *,
    base_url: str,
    name: str,
    token: str | None,
    agent: Project | None,
) -> ProviderConnection:
    """Store the server as an ``ollabridge`` connection, and its token if it has one."""
    # Connecting the same server again refreshes it instead of piling up connections.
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
            owner_id=user.id, name=name.strip(), kind=KIND, base_url=base_url, has_key=False
        )
        session.add(row)
        analytics.record(session, "connection_created", user.id, {"kind": KIND})
    had_key = row.has_key
    row.has_key = token is not None
    row.last_test = None
    await session.flush()
    if agent is not None:
        agent.connection_id = row.id
    await session.commit()  # before the secrets backend writes on its own connection
    if token is not None:
        await get_secrets_backend().put(provider_scope(row.id), model_gateway.API_KEY_NAME, token)
    elif had_key:
        await delete_scope(provider_scope(row.id))
    return row


def _paired(base_url: str, row: ProviderConnection, agent: Project | None) -> PairOut:
    agent_id = agent.id if agent else None
    return PairOut(
        server_url=_server_root(base_url),
        connection=connection_out(row),
        agent_id=agent_id,
        project_id=agent_id,
    )


async def _local_gateway(server_url: str) -> tuple[str, dict[str, Any]]:
    """Validate the address like any endpoint a user supplies, and ask the gateway about itself."""
    base_url = await model_gateway.validate_model_url(server_url)
    info = await _gateway_info(_server_root(base_url))
    if info is None:
        raise _not_a_gateway()
    return base_url, info


async def _check_local(server_url: str, user: User) -> GatewayOut:
    limiter.check(f"ollabridge-local:{user.id}", 30)
    base_url, info = await _local_gateway(server_url)
    needs = _needs(info)
    models: list[str] = []
    if needs == "nothing":
        models = await model_gateway.list_models(
            model_gateway.ResolvedConnection(
                id="", kind=KIND, name="OllaBridge", base_url=base_url, api_key=None
            )
        )
    return GatewayOut(
        server_url=_server_root(base_url),
        auth_mode=str(info["auth_mode"]),
        needs=needs,
        models=models,
    )


async def _connect_local(body: LocalIn, user: User, session: AsyncSession) -> PairOut:
    limiter.check(f"ollabridge-pair:{user.id}", 10)
    base_url, info = await _local_gateway(body.server_url)
    agent: Project | None = None
    if body.agent_id:
        agent = await agent_service.get_agent(session, user, body.agent_id)
    token: str | None = None
    if body.code:
        token = await _exchange_with_gateway(_server_root(base_url), body.code)
    elif body.api_key:
        token = body.api_key
    elif _needs(info) == "pairing_code":
        raise ApiError(
            400,
            "ollabridge_needs_pairing",
            "This OllaBridge gateway requires pairing: generate a code in its dashboard and "
            "enter it here.",
        )
    elif _needs(info) == "api_key":
        raise ApiError(
            400,
            "ollabridge_needs_key",
            "This OllaBridge gateway requires one of its API keys. Enter one, or turn on local "
            "trust or pairing in its dashboard.",
        )
    # Checked before anything is saved: a connection that cannot list models is not stored.
    await model_gateway.list_models(
        model_gateway.ResolvedConnection(
            id="", kind=KIND, name=body.name, base_url=base_url, api_key=token
        )
    )
    row = await _save(session, user, base_url=base_url, name=body.name, token=token, agent=agent)
    return _paired(base_url, row, agent)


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


@router.get("/local", response_model=GatewayOut)
async def check_local(
    user: CurrentUser,
    server_url: Annotated[str, Query(min_length=8, max_length=512)] = LOCAL_SERVER_URL,
) -> GatewayOut:
    """Look for a self-hosted OllaBridge gateway and say what connecting to it needs."""
    return await _check_local(server_url, user)


@router.post("/local", response_model=PairOut, status_code=201)
async def connect_local(body: LocalIn, user: CurrentUser, session: Db) -> PairOut:
    """Connect a self-hosted OllaBridge gateway as a model connection.

    A gateway that trusts this computer needs nothing. Otherwise send a pairing code from
    its dashboard (exchanged here for a device token, stored encrypted) or one of its API
    keys. The credential is checked by listing models before anything is saved.
    """
    return await _connect_local(body, user, session)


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
