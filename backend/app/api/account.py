"""Account data: preferences, personal templates, workspace export and privacy facts.

- ``GET/PUT /api/v1/preferences`` — preferences that follow the account to every device.
- ``/api/v1/personal-templates`` — the user's own templates, saved from their agents.
- ``GET /api/v1/account/export`` — everything the account owns, as one JSON document.
- ``GET /api/v1/account/privacy`` — what this server records and keeps, read from its
  real settings.

Nothing here changes an existing agent. New-agent defaults pre-fill the Create flow;
an agent's specification only changes when its owner saves a new version.
"""

from __future__ import annotations

import base64
import json
from typing import Annotated, Any, Literal

from agent_generator.application.runtime_project import (
    RUNNABLE_FRAMEWORK,
    check_runnable,
    spec_canonical_json,
    spec_hash,
)
from agent_generator.domain.project_spec import FrameworkChoice, ProjectSpec
from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import undefer

from app import __version__
from app.db.base import iso, utcnow
from app.db.models.account import PersonalTemplate, UserPreferences
from app.db.models.audit import AuditEvent
from app.db.models.platform import AgentVersion, KnowledgeFile, ProductEvent, ProviderConnection
from app.db.models.project import Project
from app.db.models.user import User
from app.db.session import get_session
from app.errors import ApiError
from app.secrets import get_secrets_backend
from app.security.deps import get_current_user
from app.services import agents as agent_service
from app.services import analytics, model_gateway
from app.settings import Settings, get_settings

router = APIRouter(prefix="/api/v1", tags=["account"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_session)]
Config = Annotated[Settings, Depends(get_settings)]

#: Personal templates one account may keep.
MAX_PERSONAL_TEMPLATES = 100
#: Upper bound on document bytes bundled into one workspace export.
EXPORT_KNOWLEDGE_MAX_BYTES = 50 * 1024 * 1024


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ── preferences ──────────────────────────────────────────────────────


class NewAgentDefaults(_Strict):
    """Values the Create flow starts from. ``null`` means "no preference".

    Bounds match :class:`ProjectSpec`. Existing agents are never changed by these.
    """

    framework: FrameworkChoice | None = None
    #: A model connection of this account, or ``managed`` when the server offers one.
    connection_id: str | None = Field(default=None, min_length=1, max_length=36)
    model: str | None = Field(default=None, min_length=1, max_length=128)
    #: ``auto`` designs with the chosen model when there is one, otherwise from keywords.
    planner: Literal["auto", "model", "rules"] = "auto"
    max_steps: int | None = Field(default=None, ge=1, le=50)
    max_tool_calls: int | None = Field(default=None, ge=0, le=200)
    timeout_seconds: int | None = Field(default=None, ge=5, le=3600)
    memory_turns: int | None = Field(default=None, ge=0, le=200)
    knowledge_top_k: int | None = Field(default=None, ge=1, le=20)

    @model_validator(mode="after")
    def _model_needs_connection(self) -> NewAgentDefaults:
        if self.model and not self.connection_id:
            raise ValueError("A default model needs a default connection.")
        return self


class UiPreferences(_Strict):
    #: Where to go after signing in. ``auto``: Create when you have no agents, else Projects.
    landing: Literal["auto", "projects", "create"] = "auto"
    #: Interface mode on a device that has never chosen one.
    default_developer_mode: bool = False


class ShortcutPreferences(_Strict):
    #: Two-key ("G then a letter") navigation on a device that has never chosen.
    sequences: bool = True


class Preferences(_Strict):
    new_agent: NewAgentDefaults = Field(default_factory=NewAgentDefaults)
    ui: UiPreferences = Field(default_factory=UiPreferences)
    shortcuts: ShortcutPreferences = Field(default_factory=ShortcutPreferences)


class PreferencesOut(Preferences):
    updated_at: str | None = None
    #: Saved values that no longer apply (for example a deleted connection), in plain words.
    notices: list[str] = []


async def _connection_exists(
    session: AsyncSession, user: User, settings: Settings, connection_id: str
) -> bool:
    if connection_id == model_gateway.MANAGED_ID:
        return model_gateway.managed_connection(settings) is not None
    row = await session.get(ProviderConnection, connection_id)
    return row is not None and row.owner_id == user.id


async def _stored_preferences(
    session: AsyncSession, user: User
) -> tuple[Preferences, str | None, list[str]]:
    row = await session.get(UserPreferences, user.id)
    if row is None:
        return Preferences(), None, []
    try:
        return Preferences.model_validate(row.data), iso(row.updated_at), []
    except ValidationError:
        return (
            Preferences(),
            iso(row.updated_at),
            ["Your saved preferences could not be read and are shown with their defaults."],
        )


async def _preferences_out(session: AsyncSession, user: User, settings: Settings) -> PreferencesOut:
    prefs, updated_at, notices = await _stored_preferences(session, user)
    defaults = prefs.new_agent
    if defaults.connection_id and not await _connection_exists(
        session, user, settings, defaults.connection_id
    ):
        defaults = defaults.model_copy(update={"connection_id": None, "model": None})
        notices.append(
            "The default model connection for new agents no longer exists. Choose another one."
        )
    return PreferencesOut(
        new_agent=defaults,
        ui=prefs.ui,
        shortcuts=prefs.shortcuts,
        updated_at=updated_at,
        notices=notices,
    )


@router.get("/preferences", response_model=PreferencesOut)
async def get_preferences(user: CurrentUser, session: Db, settings: Config) -> PreferencesOut:
    """The account's preferences (defaults when none were saved)."""
    return await _preferences_out(session, user, settings)


@router.put("/preferences", response_model=PreferencesOut)
async def put_preferences(
    body: Preferences, user: CurrentUser, session: Db, settings: Config
) -> PreferencesOut:
    """Replace the account's preferences. Existing agents are not changed."""
    defaults = body.new_agent
    if defaults.connection_id and not await _connection_exists(
        session, user, settings, defaults.connection_id
    ):
        # Same answer for "missing" and "someone else's": never confirm that an id exists.
        raise ApiError(422, "connection_not_found", "That model connection does not exist.")
    limit = settings.run_timeout_seconds_max
    if defaults.timeout_seconds is not None and defaults.timeout_seconds > limit:
        raise ApiError(
            422,
            "timeout_above_server_limit",
            f"This server stops every run after {limit} seconds. Choose {limit} or less.",
        )
    row = await session.get(UserPreferences, user.id)
    data = body.model_dump(mode="json")
    if row is None:
        session.add(UserPreferences(user_id=user.id, data=data))
    else:
        row.data = data
        row.updated_at = utcnow()
    await session.flush()
    return await _preferences_out(session, user, settings)


# ── personal templates ───────────────────────────────────────────────


class PersonalTemplateIn(_Strict):
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=500)
    #: Save this agent's specification (its current version unless ``version`` is given)…
    agent_id: str | None = None
    version: int | None = Field(default=None, ge=1)
    #: …or this specification.
    spec: ProjectSpec | None = None

    @model_validator(mode="after")
    def _one_source(self) -> PersonalTemplateIn:
        if (self.agent_id is None) == (self.spec is None):
            raise ValueError("Send either an agent id or a specification.")
        if self.version is not None and self.agent_id is None:
            raise ValueError("A version number needs an agent id.")
        return self


class PersonalTemplatePatch(_Strict):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=500)


class PersonalTemplateOut(BaseModel):
    id: str
    name: str
    description: str
    framework: str
    #: True when agents made from it can run on this server (otherwise export only).
    runnable: bool
    #: Model id saved in the specification (choose a model when creating an agent).
    model: str
    agents: int
    tasks: int
    tools: list[str]
    knowledge: bool
    spec_hash: str
    #: Provenance: the agent and version it was saved from (the agent may since be deleted).
    source_agent_id: str | None
    source_version: int | None
    created_at: str
    updated_at: str


class PersonalTemplateDetailOut(PersonalTemplateOut):
    spec: ProjectSpec


def _template_spec(row: PersonalTemplate) -> ProjectSpec:
    return ProjectSpec.model_validate(json.loads(row.spec_json))


def _template_out(row: PersonalTemplate, spec: ProjectSpec | None = None) -> dict[str, Any]:
    spec = spec or _template_spec(row)
    errors, _ = check_runnable(spec)
    return {
        "id": row.id,
        "name": row.name,
        "description": row.description,
        "framework": spec.framework.value,
        "runnable": spec.framework == RUNNABLE_FRAMEWORK and not errors,
        "model": spec.llm.model,
        "agents": len(spec.agents),
        "tasks": len(spec.tasks),
        "tools": [tool.template for tool in spec.tools],
        "knowledge": spec.knowledge.enabled,
        "spec_hash": row.spec_hash,
        "source_agent_id": row.source_agent_id,
        "source_version": row.source_version,
        "created_at": iso(row.created_at) or "",
        "updated_at": iso(row.updated_at) or "",
    }


async def _get_template(session: AsyncSession, user: User, template_id: str) -> PersonalTemplate:
    row = await session.get(PersonalTemplate, template_id)
    if row is None or row.owner_id != user.id:
        raise ApiError(404, "template_not_found", "That template does not exist.")
    return row


@router.get("/personal-templates", response_model=list[PersonalTemplateOut])
async def list_personal_templates(user: CurrentUser, session: Db) -> list[PersonalTemplateOut]:
    rows = (
        (
            await session.execute(
                select(PersonalTemplate)
                .where(PersonalTemplate.owner_id == user.id)
                .order_by(PersonalTemplate.created_at.desc())
            )
        )
        .scalars()
        .all()
    )
    return [PersonalTemplateOut(**_template_out(row)) for row in rows]


@router.post("/personal-templates", response_model=PersonalTemplateDetailOut, status_code=201)
async def create_personal_template(
    body: PersonalTemplateIn, user: CurrentUser, session: Db
) -> PersonalTemplateDetailOut:
    """Save an agent's version (or a specification) as a private template."""
    count = (
        await session.execute(
            select(func.count())
            .select_from(PersonalTemplate)
            .where(PersonalTemplate.owner_id == user.id)
        )
    ).scalar_one()
    if count >= MAX_PERSONAL_TEMPLATES:
        raise ApiError(
            409,
            "template_limit_reached",
            f"You can keep up to {MAX_PERSONAL_TEMPLATES} templates. Delete one to save another.",
        )
    source_version: int | None = None
    if body.agent_id is not None:
        agent = await agent_service.get_agent(session, user, body.agent_id)
        version = await agent_service.get_version(session, agent, body.version)
        spec = agent_service.parse_spec(json.loads(version.spec_json))
        source_version = version.number
    else:
        assert body.spec is not None
        spec = body.spec
    row = PersonalTemplate(
        owner_id=user.id,
        name=body.name.strip() or "Template",
        description=body.description.strip(),
        spec_json=spec_canonical_json(spec),
        spec_hash=spec_hash(spec),
        source_agent_id=body.agent_id,
        source_version=source_version,
    )
    session.add(row)
    await session.flush()
    return PersonalTemplateDetailOut(**_template_out(row, spec), spec=spec)


@router.get("/personal-templates/{template_id}", response_model=PersonalTemplateDetailOut)
async def get_personal_template(
    template_id: str, user: CurrentUser, session: Db
) -> PersonalTemplateDetailOut:
    row = await _get_template(session, user, template_id)
    spec = _template_spec(row)
    return PersonalTemplateDetailOut(**_template_out(row, spec), spec=spec)


@router.patch("/personal-templates/{template_id}", response_model=PersonalTemplateOut)
async def update_personal_template(
    template_id: str, body: PersonalTemplatePatch, user: CurrentUser, session: Db
) -> PersonalTemplateOut:
    """Rename a template or change its description. Its specification never changes."""
    row = await _get_template(session, user, template_id)
    if body.name is not None:
        row.name = body.name.strip() or row.name
    if body.description is not None:
        row.description = body.description.strip()
    row.updated_at = utcnow()
    await session.flush()
    return PersonalTemplateOut(**_template_out(row))


@router.delete("/personal-templates/{template_id}", status_code=204, response_class=Response)
async def delete_personal_template(template_id: str, user: CurrentUser, session: Db) -> Response:
    """Delete a template. Agents created from it are not affected."""
    row = await _get_template(session, user, template_id)
    await session.delete(row)
    return Response(status_code=204)


# ── workspace export ─────────────────────────────────────────────────


class ExportAccountOut(BaseModel):
    id: str
    username: str
    email: str | None
    sign_in: str
    role: str
    created_at: str


class ExportConnectionOut(BaseModel):
    id: str
    name: str
    kind: str
    base_url: str
    default_model: str | None
    #: Whether a key is stored. The key itself is never exported.
    has_key: bool


class ExportVersionOut(BaseModel):
    number: int
    spec_hash: str
    spec: dict[str, Any]
    runnable: bool
    validation: dict[str, Any]
    planner: str | None
    note: str | None
    engine_version: str
    runtime_version: str
    created_at: str


class ExportKnowledgeFileOut(BaseModel):
    filename: str
    size_bytes: int
    sha256: str
    status: str
    chunk_count: int
    created_at: str
    #: The original file, base64-encoded — only with ``include_knowledge=true``.
    data_base64: str | None = None


class ExportAgentOut(BaseModel):
    id: str
    name: str
    description: str
    framework: str
    template_id: str | None
    connection_id: str | None
    current_version: int | None
    published: bool
    created_at: str
    updated_at: str
    versions: list[ExportVersionOut]
    knowledge_files: list[ExportKnowledgeFileOut]
    #: Names of the agent's stored secrets. Values are never exported.
    secret_names: list[str]


class WorkspaceExportOut(BaseModel):
    format: Literal["agent-generator.workspace"] = "agent-generator.workspace"
    format_version: Literal[1] = 1
    exported_at: str
    server_version: str
    account: ExportAccountOut
    preferences: Preferences
    connections: list[ExportConnectionOut]
    agents: list[ExportAgentOut]
    personal_templates: list[PersonalTemplateDetailOut]
    #: What this document deliberately leaves out.
    not_included: list[str]


@router.get("/account/export", response_model=WorkspaceExportOut)
async def export_workspace(
    response: Response,
    user: CurrentUser,
    session: Db,
    include_knowledge: Annotated[
        bool, Query(description="Also include the original documents (base64).")
    ] = False,
) -> WorkspaceExportOut:
    """Everything this account owns, as one JSON document.

    Secret values, API keys and pairing tokens are never included. Documents are
    described by name, size and checksum; their contents only when asked for.
    """
    agents = list(
        (
            await session.execute(
                select(Project).where(Project.owner_id == user.id).order_by(Project.created_at)
            )
        )
        .scalars()
        .all()
    )
    agent_ids = [a.id for a in agents]
    versions: dict[str, list[AgentVersion]] = {a: [] for a in agent_ids}
    files: dict[str, list[KnowledgeFile]] = {a: [] for a in agent_ids}
    if agent_ids:
        for version in (
            await session.execute(
                select(AgentVersion)
                .where(AgentVersion.agent_id.in_(agent_ids))
                .order_by(AgentVersion.agent_id, AgentVersion.number)
            )
        ).scalars():
            versions[version.agent_id].append(version)
        stmt = (
            select(KnowledgeFile)
            .where(KnowledgeFile.owner_id == user.id)
            .order_by(KnowledgeFile.created_at)
        )
        if include_knowledge:
            total = (
                await session.execute(
                    select(func.coalesce(func.sum(KnowledgeFile.size_bytes), 0)).where(
                        KnowledgeFile.owner_id == user.id
                    )
                )
            ).scalar_one()
            if int(total) > EXPORT_KNOWLEDGE_MAX_BYTES:
                raise ApiError(
                    413,
                    "export_too_large",
                    "Your documents are too large for one export. Export without documents, "
                    "or download each agent's project with its documents from Export.",
                )
            stmt = stmt.options(undefer(KnowledgeFile.data))
        for file in (await session.execute(stmt)).scalars():
            files.setdefault(file.agent_id, []).append(file)

    connections = await model_gateway.list_connection_rows(session, user.id)
    templates = (
        (
            await session.execute(
                select(PersonalTemplate)
                .where(PersonalTemplate.owner_id == user.id)
                .order_by(PersonalTemplate.created_at)
            )
        )
        .scalars()
        .all()
    )
    prefs, _, _ = await _stored_preferences(session, user)
    backend = get_secrets_backend()
    current = {a.current_version_id for a in agents if a.current_version_id}

    exported_agents = []
    for agent in agents:
        own_versions = versions.get(agent.id, [])
        exported_agents.append(
            ExportAgentOut(
                id=agent.id,
                name=agent.name,
                description=agent.description or "",
                framework=agent.framework,
                template_id=agent.template_id,
                connection_id=agent.connection_id,
                current_version=next((v.number for v in own_versions if v.id in current), None),
                published=agent.publish_key_hash is not None,
                created_at=iso(agent.created_at) or "",
                updated_at=iso(agent.updated_at) or "",
                versions=[
                    ExportVersionOut(
                        number=v.number,
                        spec_hash=v.spec_hash,
                        spec=json.loads(v.spec_json),
                        runnable=v.runnable,
                        validation=v.validation,
                        planner=v.planner,
                        note=v.note,
                        engine_version=v.engine_version,
                        runtime_version=v.runtime_version,
                        created_at=iso(v.created_at) or "",
                    )
                    for v in own_versions
                ],
                knowledge_files=[
                    ExportKnowledgeFileOut(
                        filename=f.filename,
                        size_bytes=f.size_bytes,
                        sha256=f.sha256,
                        status=f.status,
                        chunk_count=f.chunk_count,
                        created_at=iso(f.created_at) or "",
                        data_base64=base64.b64encode(f.data).decode("ascii")
                        if include_knowledge
                        else None,
                    )
                    for f in files.get(agent.id, [])
                ],
                secret_names=sorted(record.key for record in await backend.list(agent.id)),
            )
        )

    now = utcnow()
    not_included = [
        "Secret values, API keys and OllaBridge pairing tokens.",
        "Run history (inputs, answers and traces). Open History to review runs.",
    ]
    if not include_knowledge:
        not_included.append("The contents of uploaded documents (names and checksums only).")
    analytics.record(session, "workspace_exported", user.id, {"result": "ok"})
    response.headers["Content-Disposition"] = (
        f'attachment; filename="agent-generator-workspace-{now:%Y%m%d}.json"'
    )
    return WorkspaceExportOut(
        exported_at=iso(now) or "",
        server_version=__version__,
        account=ExportAccountOut(
            id=user.id,
            username=user.username,
            email=user.email,
            sign_in=user.provider,
            role=user.role,
            created_at=iso(user.created_at) or "",
        ),
        preferences=prefs,
        connections=[
            ExportConnectionOut(
                id=c.id,
                name=c.name,
                kind=c.kind,
                base_url=c.base_url,
                default_model=c.default_model,
                has_key=c.has_key,
            )
            for c in connections
        ],
        agents=exported_agents,
        personal_templates=[
            PersonalTemplateDetailOut(**_template_out(t, spec), spec=spec)
            for t in templates
            for spec in (_template_spec(t),)
        ],
        not_included=not_included,
    )


# ── privacy facts ────────────────────────────────────────────────────


class RecordingOut(BaseModel):
    enabled: bool
    #: ``operator`` — set by a server setting; ``always`` — cannot be switched off.
    controlled_by: Literal["operator", "always"]
    #: The server setting that controls it, when there is one.
    setting: str | None
    #: Whether this account can switch it (no account-level switches exist in this release).
    user_can_change: bool = False
    detail: str


class ProductAnalyticsOut(RecordingOut):
    #: Property keys an event may carry. Anything else is dropped before storing.
    allowed_properties: list[str]
    #: Events recorded for this account so far, by name.
    your_events: dict[str, int]


class AuditLogOut(RecordingOut):
    #: Audit records about this account's actions.
    your_records: int


class RetentionOut(BaseModel):
    #: Finished runs older than this many days are deleted. 0: kept until deleted.
    run_retention_days: int
    #: True when a worker on this server applies the retention period.
    automatic_deletion: bool
    detail: str
    other_data: str


class PrivacyOut(BaseModel):
    product_analytics: ProductAnalyticsOut
    error_reporting: RecordingOut
    tracing: RecordingOut
    audit_log: AuditLogOut
    access_log: RecordingOut
    retention: RetentionOut
    #: Agents of this account published as an API (anyone with the key can call them).
    published_agents: int


def _retention(settings: Settings) -> RetentionOut:
    days = settings.retention_days
    other = (
        "Agents, versions, documents, model connections and templates are kept until you "
        "delete them or delete your account. Audit records and analytics events are not "
        "deleted automatically."
    )
    if days == 0:
        return RetentionOut(
            run_retention_days=0,
            automatic_deletion=False,
            detail="This server does not delete runs automatically (AG_RETENTION_DAYS=0).",
            other_data=other,
        )
    if settings.worker_mode == "off":
        return RetentionOut(
            run_retention_days=days,
            automatic_deletion=False,
            detail=(
                f"The retention period is {days} days, but running agents is switched off on "
                "this server, so no worker deletes old runs."
            ),
            other_data=other,
        )
    where = "the run worker" if settings.worker_mode == "external" else "this server"
    return RetentionOut(
        run_retention_days=days,
        automatic_deletion=True,
        detail=(
            f"Finished runs and their events are deleted by {where} {days} days after they "
            "were started."
        ),
        other_data=other,
    )


@router.get("/account/privacy", response_model=PrivacyOut)
async def privacy(user: CurrentUser, session: Db, settings: Config) -> PrivacyOut:
    """What this server records about the account and how long it keeps it."""
    your_events = dict(
        (
            await session.execute(
                select(ProductEvent.name, func.count())
                .where(ProductEvent.user_id == user.id)
                .group_by(ProductEvent.name)
            )
        ).all()
    )
    your_audit = (
        await session.execute(
            select(func.count()).select_from(AuditEvent).where(AuditEvent.actor_id == user.id)
        )
    ).scalar_one()
    published = (
        await session.execute(
            select(func.count())
            .select_from(Project)
            .where(Project.owner_id == user.id, Project.publish_key_hash.is_not(None))
        )
    ).scalar_one()
    access_logged = settings.log_level in ("DEBUG", "INFO")
    return PrivacyOut(
        product_analytics=ProductAnalyticsOut(
            enabled=settings.product_analytics,
            controlled_by="operator",
            setting="AG_PRODUCT_ANALYTICS",
            detail=(
                "Records that something happened (an agent was created, a run finished) with a "
                "few enumerated properties, stored in this server's database. Prompts, answers, "
                "file names, URLs and credentials are never recorded. Nothing is sent to a "
                "third party."
                if settings.product_analytics
                else "Switched off on this server: no product events are recorded."
            ),
            allowed_properties=sorted(analytics.ALLOWED_PROPS),
            your_events={str(k): int(v) for k, v in your_events.items()},
        ),
        error_reporting=RecordingOut(
            enabled=settings.sentry_dsn is not None,
            controlled_by="operator",
            setting="AG_SENTRY_DSN",
            detail=(
                "Server errors and a sample of request timings are reported to the operator's "
                "Sentry project without default personal data (send_default_pii is off)."
                if settings.sentry_dsn is not None
                else "Not configured: server errors are not sent to an error-reporting service."
            ),
        ),
        tracing=RecordingOut(
            enabled=settings.otlp_endpoint is not None,
            controlled_by="operator",
            setting="AG_OTLP_ENDPOINT",
            detail=(
                "Request traces (timings, routes and status codes) are exported to the "
                "operator's OpenTelemetry collector."
                if settings.otlp_endpoint is not None
                else "Not configured: request traces are not exported."
            ),
        ),
        audit_log=AuditLogOut(
            enabled=True,
            controlled_by="always",
            setting=None,
            detail=(
                "Every change made through the API (create, update, delete) is recorded with "
                "the method, path, status code, account, IP address, browser and request id — "
                "never the request body. Required for security; it cannot be switched off. "
                "Administrators can read it."
            ),
            your_records=int(your_audit),
        ),
        access_log=RecordingOut(
            enabled=access_logged,
            controlled_by="operator",
            setting="AG_LOG_LEVEL",
            detail=(
                "Each request writes one line to the server's log output with the method, path, "
                "status code, duration and account id. Request bodies are not logged."
                if access_logged
                else f"The server logs at level {settings.log_level}, so requests are not "
                "written to its log output."
            ),
        ),
        retention=_retention(settings),
        published_agents=int(published),
    )
