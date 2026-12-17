"""Agents: plan, create, version, inspect, export, publish.

The specification sent to ``POST /api/v1/agents`` is the specification that is stored,
generated from, run and exported. It is never re-planned behind the user's back.
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import secrets as pysecrets
import zipfile
from typing import Annotated, Any, Literal

from agent_generator.agent_runtime.tools import required_credentials
from agent_generator.application.runtime_planning import (
    PlanningError,
    plan_with_model,
    plan_with_rules,
)
from agent_generator.domain.project_spec import ProjectSpec
from agent_generator.starter_templates import STARTER_TEMPLATES, instantiate
from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import iso, utcnow
from app.db.models.platform import AgentVersion, ProviderConnection
from app.db.models.project import Project
from app.db.models.user import User
from app.db.session import get_session
from app.errors import ApiError
from app.secrets import get_secrets_backend
from app.security.deps import get_current_user
from app.security.ratelimit import limiter
from app.services import agents as agent_service
from app.services import analytics, knowledge, model_gateway
from app.settings import Settings, get_settings

router = APIRouter(prefix="/api/v1/agents", tags=["agents"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_session)]

_PROVIDER_ERROR_CODES = {
    "provider_auth_failed",
    "model_not_found",
    "provider_rate_limited",
    "provider_unavailable",
    "provider_unreachable",
    "provider_timeout",
    "provider_bad_request",
    "provider_bad_response",
    "tools_unsupported",
}
# Fixed timestamp so the same version always exports byte-identical archives.
_ZIP_EPOCH = (2020, 1, 1, 0, 0, 0)


# ── schemas ──────────────────────────────────────────────────────────


class PlanIn(BaseModel):
    prompt: str = Field(min_length=1, max_length=8000, description="What the agent should do.")
    planner: Literal["auto", "model", "rules"] = Field(
        default="auto",
        description="'model' designs with the chosen model; 'rules' drafts from keywords; "
        "'auto' uses the model when a connection and model are given, otherwise rules.",
    )
    connection_id: str | None = None
    model: str | None = Field(default=None, max_length=128)


class PlanOut(BaseModel):
    spec: ProjectSpec
    planner: Literal["model", "rules"]
    detail: str
    warnings: list[str]
    errors: list[str]
    runnable: bool
    usage: dict[str, Any] | None = None


class ValidationOut(BaseModel):
    errors: list[str] = []
    warnings: list[str] = []


class VersionOut(BaseModel):
    id: str
    number: int
    spec_hash: str
    runnable: bool
    validation: ValidationOut
    planner: str | None
    note: str | None
    engine_version: str
    runtime_version: str
    created_at: str


class VersionDetailOut(VersionOut):
    spec: ProjectSpec


class AgentOut(BaseModel):
    id: str
    name: str
    description: str
    framework: str
    model: str | None
    connection_id: str | None
    template_id: str | None
    runnable: bool
    version: int | None
    published: bool
    created_at: str
    updated_at: str


class ConnectionRef(BaseModel):
    id: str
    name: str
    kind: str


class AgentDetailOut(AgentOut):
    current_version: VersionDetailOut | None
    connection: ConnectionRef | None
    #: Names of credentials the agent's tools need, and which of them are set.
    secrets_required: list[str]
    secrets_set: list[str]
    knowledge_files: int
    #: What must be done before the agent can run (empty when it is ready).
    setup_needed: list[str]
    publish_key_hint: str | None


class AgentCreateIn(BaseModel):
    spec: ProjectSpec | None = Field(default=None, description="The approved specification.")
    template_id: str | None = Field(
        default=None, description="Start from a starter template instead."
    )
    name: str | None = Field(default=None, max_length=128)
    connection_id: str | None = None
    model: str | None = Field(default=None, max_length=128, description="Model for a template.")
    planner: Literal["model", "rules", "template", "manual"] | None = None
    note: str | None = Field(default=None, max_length=280)


class AgentPatchIn(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    connection_id: str | None = Field(
        default=None, description="Empty string clears the connection."
    )
    spec: ProjectSpec | None = Field(
        default=None, description="A changed specification creates a new version."
    )
    note: str | None = Field(default=None, max_length=280)


class FileOut(BaseModel):
    path: str
    size: int
    language: str


class FileContentOut(BaseModel):
    path: str
    content: str


class PublishOut(BaseModel):
    published: bool
    #: Shown once, at publish time. Store it; it cannot be retrieved later.
    api_key: str | None = None
    key_hint: str | None = None
    endpoint: str | None = None
    published_at: str | None = None


# ── helpers ──────────────────────────────────────────────────────────


async def _check_connection(session: AsyncSession, user: User, connection_id: str | None) -> None:
    if not connection_id:
        return
    if connection_id == model_gateway.MANAGED_ID:
        if model_gateway.managed_connection(get_settings()) is None:
            raise ApiError(
                409, "model_not_configured", "Managed models are not available on this server."
            )
        return
    await model_gateway.get_connection_row(session, user.id, connection_id)


async def _versions_by_id(session: AsyncSession, ids: list[str]) -> dict[str, AgentVersion]:
    if not ids:
        return {}
    rows = (
        (await session.execute(select(AgentVersion).where(AgentVersion.id.in_(ids))))
        .scalars()
        .all()
    )
    return {row.id: row for row in rows}


async def _detail(session: AsyncSession, user: User, agent: Project) -> AgentDetailOut:
    version: AgentVersion | None = None
    if agent.current_version_id:
        version = await agent_service.get_version(session, agent)
    summary = agent_service.agent_summary(agent, version)
    spec = json.loads(version.spec_json) if version else {}
    required = required_credentials(spec) if version and version.runnable else []
    stored = {record.key for record in await get_secrets_backend().list(agent.id)}
    files, _ = await knowledge.usage(session, agent.id)

    connection: ConnectionRef | None = None
    setup: list[str] = []
    if agent.connection_id == model_gateway.MANAGED_ID:
        managed = model_gateway.managed_connection(get_settings())
        if managed is not None:
            connection = ConnectionRef(id=managed.id, name=managed.name, kind=managed.kind)
    elif agent.connection_id:
        row = await session.get(ProviderConnection, agent.connection_id)
        if row is not None and row.owner_id == user.id:
            connection = ConnectionRef(id=row.id, name=row.name, kind=row.kind)
    if version is None:
        setup.append("This agent has no specification. Create a new agent from its description.")
    elif not version.runnable:
        setup.append("This agent can be exported, but only LangGraph agents can run here.")
    else:
        if connection is None:
            setup.append("Choose a model connection.")
        if not (spec.get("llm") or {}).get("model"):
            setup.append("Choose a model.")
        if (spec.get("knowledge") or {}).get("enabled") and files == 0:
            setup.append("Upload at least one document.")
        missing = [name for name in required if name not in stored]
        if missing:
            setup.append("Add the secret " + ", ".join(missing) + " to enable all tools.")
    return AgentDetailOut(
        **summary,
        current_version=VersionDetailOut(**agent_service.version_detail(version))
        if version
        else None,
        connection=connection,
        secrets_required=required,
        secrets_set=sorted(stored),
        knowledge_files=files,
        setup_needed=setup,
        publish_key_hint=agent.publish_key_hint,
    )


def _language(path: str) -> str:
    for suffix, name in (
        (".py", "python"),
        (".md", "markdown"),
        (".json", "json"),
        (".toml", "toml"),
        (".yaml", "yaml"),
        (".yml", "yaml"),
        (".txt", "text"),
        ("Dockerfile", "dockerfile"),
    ):
        if path.endswith(suffix):
            return name
    return "text"


def _zip_blocking(root: str, files: dict[str, str], extra: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        entries: dict[str, bytes] = {
            path: content.encode("utf-8") for path, content in files.items()
        }
        entries.update(extra)
        for path in sorted(entries):
            info = zipfile.ZipInfo(f"{root}/{path}", date_time=_ZIP_EPOCH)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            archive.writestr(info, entries[path])
    return buffer.getvalue()


# ── plan ─────────────────────────────────────────────────────────────


@router.post("/plan", response_model=PlanOut)
async def plan_agent(body: PlanIn, user: CurrentUser, session: Db) -> PlanOut:
    """Draft a specification from a description. Nothing is saved.

    The response says which planner produced the draft. A model failure is an error —
    it is never silently replaced by the keyword planner.
    """
    settings = get_settings()
    limiter.check(f"plan:{user.id}", settings.rate_limit_plan_per_minute)
    use_model = body.planner == "model" or (
        body.planner == "auto" and bool(body.connection_id and body.model)
    )
    try:
        if use_model:
            if not (body.connection_id and body.model):
                raise ApiError(
                    422,
                    "model_required",
                    "Choose a model connection and a model to design with a model.",
                )
            connection = await model_gateway.resolve_connection(
                session, user.id, body.connection_id
            )
            client = connection.client(body.model)
            outcome = await asyncio.to_thread(
                plan_with_model, body.prompt, client, model=body.model
            )
        else:
            outcome = await asyncio.to_thread(plan_with_rules, body.prompt, model=body.model or "")
            if body.planner == "auto":
                outcome.detail = (
                    "No model was selected, so this draft was made from keywords in your "
                    "description. Choose a model to have it designed by a model."
                )
    except PlanningError as exc:
        status = 502 if exc.code in _PROVIDER_ERROR_CODES else 422
        raise ApiError(status, exc.code, exc.message) from exc
    analytics.record(session, "agent_planned", user.id, {"planner": outcome.planner})
    return PlanOut(
        spec=outcome.spec,
        planner=outcome.planner,
        detail=outcome.detail,
        warnings=outcome.warnings,
        errors=outcome.errors,
        runnable=outcome.runnable,
        usage=outcome.usage,
    )


# ── CRUD ─────────────────────────────────────────────────────────────


@router.post("", response_model=AgentDetailOut, status_code=201)
async def create_agent(body: AgentCreateIn, user: CurrentUser, session: Db) -> AgentDetailOut:
    if (body.spec is None) == (body.template_id is None):
        raise ApiError(
            422, "spec_or_template_required", "Send either a specification or a template id."
        )
    await _check_connection(session, user, body.connection_id)
    template_id: str | None = None
    if body.template_id is not None:
        if body.template_id not in STARTER_TEMPLATES:
            raise ApiError(404, "template_not_found", "That template does not exist.")
        template_id = body.template_id
        spec = instantiate(template_id, model=(body.model or "").strip(), name=body.name)
        planner = "template"
        name = body.name or STARTER_TEMPLATES[template_id]["name"]
    else:
        assert body.spec is not None
        spec = body.spec
        planner = body.planner or "manual"
        name = body.name
    agent, _ = await agent_service.create_agent(
        session,
        user,
        spec,
        name=name,
        connection_id=body.connection_id,
        template_id=template_id,
        planner=planner,
        note=body.note,
    )
    analytics.record(
        session,
        "agent_created",
        user.id,
        {"planner": planner, "framework": agent.framework, "template": template_id},
    )
    return await _detail(session, user, agent)


@router.get("", response_model=list[AgentOut])
async def list_agents(
    user: CurrentUser,
    session: Db,
    q: Annotated[
        str | None, Query(max_length=100, description="Filter by name or description.")
    ] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
) -> list[AgentOut]:
    stmt = (
        select(Project)
        .where(Project.owner_id == user.id)
        .order_by(Project.updated_at.desc())
        .limit(limit)
    )
    if q:
        needle = f"%{q.strip()}%"
        stmt = stmt.where(Project.name.ilike(needle) | Project.description.ilike(needle))
    agents = list((await session.execute(stmt)).scalars().all())
    versions = await _versions_by_id(
        session, [a.current_version_id for a in agents if a.current_version_id]
    )
    return [
        AgentOut(**agent_service.agent_summary(a, versions.get(a.current_version_id or "")))
        for a in agents
    ]


@router.get("/{agent_id}", response_model=AgentDetailOut)
async def get_agent(agent_id: str, user: CurrentUser, session: Db) -> AgentDetailOut:
    agent = await agent_service.get_agent(session, user, agent_id)
    return await _detail(session, user, agent)


@router.patch("/{agent_id}", response_model=AgentDetailOut)
async def update_agent(
    agent_id: str, body: AgentPatchIn, user: CurrentUser, session: Db
) -> AgentDetailOut:
    agent = await agent_service.get_agent(session, user, agent_id)
    if body.name is not None:
        agent.name = body.name.strip()[:128] or agent.name
    if body.connection_id is not None:
        await _check_connection(session, user, body.connection_id or None)
        agent.connection_id = body.connection_id or None
    if body.spec is not None:
        await agent_service.update_spec(session, user, agent, body.spec, note=body.note)
        analytics.record(session, "agent_version_created", user.id, {"framework": agent.framework})
    agent.updated_at = utcnow()
    await session.flush()
    return await _detail(session, user, agent)


@router.delete("/{agent_id}", status_code=204, response_class=Response)
async def delete_agent(agent_id: str, user: CurrentUser, session: Db) -> Response:
    """Delete the agent with its versions, runs, documents and secrets."""
    agent = await agent_service.get_agent(session, user, agent_id)
    analytics.record(session, "agent_deleted", user.id, {})
    await agent_service.delete_agent(session, agent)
    return Response(status_code=204)


@router.post("/{agent_id}/duplicate", response_model=AgentDetailOut, status_code=201)
async def duplicate_agent(agent_id: str, user: CurrentUser, session: Db) -> AgentDetailOut:
    """Copy the agent's current specification into a new agent.

    Documents and secrets are not copied.
    """
    source = await agent_service.get_agent(session, user, agent_id)
    version = await agent_service.get_version(session, source)
    spec = agent_service.parse_spec(json.loads(version.spec_json))
    agent, _ = await agent_service.create_agent(
        session,
        user,
        spec,
        name=f"Copy of {source.name}"[:128],
        connection_id=source.connection_id,
        template_id=source.template_id,
        planner=version.planner,
        note=f"Copied from {source.name}"[:280],
    )
    return await _detail(session, user, agent)


# ── versions ─────────────────────────────────────────────────────────


@router.get("/{agent_id}/versions", response_model=list[VersionOut])
async def list_versions(agent_id: str, user: CurrentUser, session: Db) -> list[VersionOut]:
    agent = await agent_service.get_agent(session, user, agent_id)
    rows = (
        (
            await session.execute(
                select(AgentVersion)
                .where(AgentVersion.agent_id == agent.id)
                .order_by(AgentVersion.number.desc())
            )
        )
        .scalars()
        .all()
    )
    return [VersionOut(**agent_service.version_summary(v)) for v in rows]


@router.get("/{agent_id}/versions/{number}", response_model=VersionDetailOut)
async def get_version(
    agent_id: str, number: int, user: CurrentUser, session: Db
) -> VersionDetailOut:
    agent = await agent_service.get_agent(session, user, agent_id)
    version = await agent_service.get_version(session, agent, number)
    return VersionDetailOut(**agent_service.version_detail(version))


@router.post("/{agent_id}/versions/{number}/restore", response_model=AgentDetailOut)
async def restore_version(
    agent_id: str, number: int, user: CurrentUser, session: Db
) -> AgentDetailOut:
    """Make an earlier specification current again, as a new version."""
    agent = await agent_service.get_agent(session, user, agent_id)
    old = await agent_service.get_version(session, agent, number)
    spec = agent_service.parse_spec(json.loads(old.spec_json))
    await agent_service.update_spec(
        session, user, agent, spec, planner=old.planner, note=f"Restored from version {number}"
    )
    return await _detail(session, user, agent)


# ── files and export ─────────────────────────────────────────────────


@router.get("/{agent_id}/files", response_model=list[FileOut])
async def list_files(
    agent_id: str,
    user: CurrentUser,
    session: Db,
    version: Annotated[int | None, Query(ge=1)] = None,
) -> list[FileOut]:
    agent = await agent_service.get_agent(session, user, agent_id)
    row = await agent_service.get_version(session, agent, version, with_files=True)
    return [
        FileOut(path=path, size=len(content.encode("utf-8")), language=_language(path))
        for path, content in sorted(row.files.items())
    ]


@router.get("/{agent_id}/files/content", response_model=FileContentOut)
async def get_file(
    agent_id: str,
    user: CurrentUser,
    session: Db,
    path: Annotated[str, Query(max_length=512)],
    version: Annotated[int | None, Query(ge=1)] = None,
) -> FileContentOut:
    agent = await agent_service.get_agent(session, user, agent_id)
    row = await agent_service.get_version(session, agent, version, with_files=True)
    # A dictionary lookup: the path is never used to touch the file system.
    if path not in row.files:
        raise ApiError(404, "file_not_found", "That file is not part of this version.")
    return FileContentOut(path=path, content=row.files[path])


@router.get(
    "/{agent_id}/export",
    response_class=Response,
    responses={
        200: {"content": {"application/zip": {}}, "description": "The project as a ZIP archive."}
    },
)
async def export_agent(
    agent_id: str,
    user: CurrentUser,
    session: Db,
    version: Annotated[int | None, Query(ge=1)] = None,
    include_knowledge: Annotated[
        bool, Query(description="Bundle this agent's documents so the export can answer from them.")
    ] = False,
) -> Response:
    """Download the generated project. Secrets are never included."""
    agent = await agent_service.get_agent(session, user, agent_id)
    row = await agent_service.get_version(session, agent, version, with_files=True)
    spec = json.loads(row.spec_json)
    extra: dict[str, bytes] = {}
    if include_knowledge:
        index = await knowledge.build_index(session, agent.id)
        payload = {"version": 1, "chunks": [chunk.__dict__ for chunk in index.chunks]}
        extra["knowledge/index.json"] = json.dumps(payload, ensure_ascii=False, indent=1).encode(
            "utf-8"
        )
        for file in await knowledge._ready_files(session, agent.id, with_data=True):
            if file.filename.lower().endswith(".csv"):
                extra[f"knowledge/files/{file.filename}"] = file.data
    root = str(spec.get("name") or "agent")
    data = await asyncio.to_thread(_zip_blocking, root, dict(row.files), extra)
    analytics.record(session, "agent_exported", user.id, {"framework": agent.framework})
    filename = f"{root}-v{row.number}.zip"
    return Response(
        content=data,
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Agent-Spec-Hash": row.spec_hash,
        },
    )


# ── publishing ───────────────────────────────────────────────────────


def hash_publish_key(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


@router.post("/{agent_id}/publish", response_model=PublishOut)
async def publish_agent(
    agent_id: str,
    request: Request,
    user: CurrentUser,
    session: Db,
    settings: Annotated[Settings, Depends(get_settings)],
) -> PublishOut:
    """Publish the agent as an API endpoint with its own key.

    Publishing again replaces the key (the old one stops working).
    """
    agent = await agent_service.get_agent(session, user, agent_id)
    version = await agent_service.get_version(session, agent)
    if not version.runnable:
        raise ApiError(
            409, "agent_not_runnable", "Only runnable agents can be published as an API."
        )
    if settings.worker_mode == "off":
        raise ApiError(503, "execution_disabled", "Running agents is switched off on this server.")
    key = "agk_" + pysecrets.token_urlsafe(32)
    agent.publish_key_hash = hash_publish_key(key)
    agent.publish_key_hint = key[-4:]
    agent.published_at = utcnow()
    analytics.record(session, "agent_published", user.id, {"target": "api"})
    base = str(request.base_url).rstrip("/")
    return PublishOut(
        published=True,
        api_key=key,
        key_hint=agent.publish_key_hint,
        endpoint=f"{base}/api/v1/published/{agent.id}/runs",
        published_at=iso(agent.published_at),
    )


@router.get("/{agent_id}/publish", response_model=PublishOut)
async def publish_status(
    agent_id: str, request: Request, user: CurrentUser, session: Db
) -> PublishOut:
    agent = await agent_service.get_agent(session, user, agent_id)
    if agent.publish_key_hash is None:
        return PublishOut(published=False)
    base = str(request.base_url).rstrip("/")
    return PublishOut(
        published=True,
        key_hint=agent.publish_key_hint,
        endpoint=f"{base}/api/v1/published/{agent.id}/runs",
        published_at=iso(agent.published_at),
    )


@router.delete("/{agent_id}/publish", response_model=PublishOut)
async def unpublish_agent(agent_id: str, user: CurrentUser, session: Db) -> PublishOut:
    agent = await agent_service.get_agent(session, user, agent_id)
    agent.publish_key_hash = None
    agent.publish_key_hint = None
    agent.published_at = None
    return PublishOut(published=False)
