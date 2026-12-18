"""What this server can do, starter templates, usage and account."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import timedelta
from typing import Annotated, Any, Literal

from agent_generator.domain.project_spec import ProjectSpec
from agent_generator.starter_templates import get_template, list_templates
from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import utcnow
from app.db.models.account import PersonalTemplate, UserPreferences
from app.db.models.audit import AuditEvent
from app.db.models.consent import AgentDraft, DraftApproval, IdempotencyRecord
from app.db.models.platform import AgentVersion, KnowledgeFile, ProviderConnection
from app.db.models.project import Project
from app.db.models.run import OPEN_STATES, Run
from app.db.models.test_case import TestCase
from app.db.models.user import User
from app.db.session import get_session
from app.errors import ApiError
from app.secrets import delete_scope, provider_scope
from app.security.deps import get_current_user
from app.services import catalog
from app.settings import Settings, get_settings

router = APIRouter(prefix="/api/v1", tags=["platform"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_session)]


class ToolOut(BaseModel):
    name: str
    title: str
    description: str
    parameters: dict[str, Any]
    returns: str
    network: bool
    writes: bool
    requires_approval: bool
    needs_knowledge: bool
    credentials: list[str]
    restrictions: str


class FrameworkOut(BaseModel):
    id: str
    #: ``run`` — runs here and can be exported. ``export`` — code generation only.
    support: Literal["run", "export"]
    #: Artifact modes the framework supports (capability matrix).
    artifact_modes: list[str] = []
    #: Whether this server's generator changes its output when ``artifact_mode`` changes.
    artifact_mode_applied: bool = False
    #: Whether ``runtime.mcp_wrapper`` adds the HTTP wrapper to this framework's export here.
    mcp_wrapper: bool = False
    #: Why the wrapper is not offered for this framework (when ``mcp_wrapper`` is false).
    mcp_wrapper_reason: str | None = None


class PublishTargetOut(BaseModel):
    id: str
    name: str
    description: str
    available: bool
    reason: str | None = None
    #: ``hosted`` (runs here), ``download`` (a file to take elsewhere), ``repository``,
    #: ``container``, ``space``, ``storage``, ``runtime`` (another agent platform),
    #: ``catalogue`` or ``protocol``.
    category: str = "download"


class ContainerBuildsOut(BaseModel):
    available: bool
    reason: str | None = None


class LimitsOut(BaseModel):
    max_agents: int
    max_runs_per_day: int
    max_concurrent_runs: int
    max_upload_bytes: int
    max_knowledge_files: int
    max_knowledge_bytes: int
    max_input_chars: int
    run_timeout_seconds: int


class CapabilitiesOut(BaseModel):
    version: str
    engine_version: str
    runtime_version: str
    auth_mode: str
    execution_enabled: bool
    #: How runs are isolated on this server, in plain words.
    isolation: str
    frameworks: list[FrameworkOut]
    tools: list[ToolOut]
    knowledge_types: list[str]
    publish_targets: list[PublishTargetOut]
    #: Building and pushing container images on this server (the Runtime workspace).
    container_builds: ContainerBuildsOut
    limits: LimitsOut
    managed_models: bool
    local_models_allowed: bool
    marketplace_available: bool


class TemplateToolOut(BaseModel):
    id: str
    title: str
    network: bool
    writes: bool
    requires_approval: bool


class TemplateRequiresOut(BaseModel):
    knowledge: bool
    network: bool
    external_write: bool
    credentials: list[str]
    tools: list[TemplateToolOut]


class TemplateOut(BaseModel):
    id: str
    name: str
    summary: str
    category: str
    capabilities: list[str]
    setup: list[str]
    example_inputs: list[str]
    expected_output: str
    acceptance: list[str]
    requires: TemplateRequiresOut


class TemplateDetailOut(TemplateOut):
    spec: ProjectSpec


class QuotaOut(BaseModel):
    used: int
    limit: int


class UsageSummaryOut(BaseModel):
    agents: QuotaOut
    runs_today: QuotaOut
    active_runs: QuotaOut
    #: Tokens reported by providers over the last 30 days (unmeasured runs excluded).
    tokens_30d: int
    runs_30d: int
    #: Plan name. There is no billing in this release; limits are set by the operator.
    plan: str


@router.get("/capabilities", response_model=CapabilitiesOut)
async def capabilities(settings: Annotated[Settings, Depends(get_settings)]) -> CapabilitiesOut:
    """What this server supports. The web app shows only what is listed as available."""
    return CapabilitiesOut(**catalog.capabilities(settings))


@router.get("/templates", response_model=list[TemplateOut])
async def templates() -> list[TemplateOut]:
    """Starter templates. Each one is covered by an automated acceptance test."""
    return [TemplateOut(**t) for t in list_templates()]


@router.get("/templates/{template_id}", response_model=TemplateDetailOut)
async def template(template_id: str) -> TemplateDetailOut:
    try:
        return TemplateDetailOut(**get_template(template_id))
    except KeyError as exc:
        raise ApiError(404, "template_not_found", "That template does not exist.") from exc


@router.get("/usage", response_model=UsageSummaryOut)
async def usage(
    user: CurrentUser, session: Db, settings: Annotated[Settings, Depends(get_settings)]
) -> UsageSummaryOut:
    """The signed-in user's consumption against the server's limits."""
    now = utcnow()
    agents = (
        await session.execute(
            select(func.count()).select_from(Project).where(Project.owner_id == user.id)
        )
    ).scalar_one()
    today = (
        await session.execute(
            select(func.count())
            .select_from(Run)
            .where(Run.owner_id == user.id, Run.created_at >= now - timedelta(days=1))
        )
    ).scalar_one()
    active = (
        await session.execute(
            select(func.count())
            .select_from(Run)
            .where(Run.owner_id == user.id, Run.status.in_(OPEN_STATES))
        )
    ).scalar_one()
    recent: Sequence[dict[str, Any] | None] = (
        (
            await session.execute(
                select(Run.usage).where(
                    Run.owner_id == user.id, Run.created_at >= now - timedelta(days=30)
                )
            )
        )
        .scalars()
        .all()
    )
    tokens = sum(
        int((u or {}).get("total_tokens") or 0) for u in recent if (u or {}).get("measured")
    )
    return UsageSummaryOut(
        agents=QuotaOut(used=int(agents), limit=settings.max_agents_per_user),
        runs_today=QuotaOut(used=int(today), limit=settings.max_runs_per_day),
        active_runs=QuotaOut(used=int(active), limit=settings.max_concurrent_runs_per_user),
        tokens_30d=tokens,
        runs_30d=len(recent),
        plan="self-hosted",
    )


@router.delete("/account", status_code=204, response_class=Response)
async def delete_account(
    user: CurrentUser,
    session: Db,
    settings: Annotated[Settings, Depends(get_settings)],
    confirm: Annotated[str, Query(description="Must be the word 'delete'.")],
) -> Response:
    """Permanently delete the account and everything it owns.

    Agents, versions, runs, documents, model connections and stored secrets are
    removed. In local mode the built-in user is recreated empty on the next request.
    With sign-in, the last active administrator cannot be deleted: nobody could
    administer the server afterwards.
    """
    if confirm != "delete":
        raise ApiError(422, "confirmation_required", "Add confirm=delete to delete the account.")
    if settings.auth_mode != "local" and user.role == "admin":
        other_admins = await session.scalar(
            select(func.count())
            .select_from(User)
            .where(User.role == "admin", User.disabled.is_(False), User.id != user.id)
        )
        if not other_admins:
            raise ApiError(
                409,
                "last_admin",
                "This is the server's only administrator account, so it cannot be deleted.",
            )
    agent_ids = list(
        (await session.execute(select(Project.id).where(Project.owner_id == user.id)))
        .scalars()
        .all()
    )
    connection_ids = list(
        (
            await session.execute(
                select(ProviderConnection.id).where(ProviderConnection.owner_id == user.id)
            )
        )
        .scalars()
        .all()
    )
    await session.execute(delete(KnowledgeFile).where(KnowledgeFile.owner_id == user.id))
    await session.execute(delete(Run).where(Run.owner_id == user.id))
    await session.execute(delete(TestCase).where(TestCase.owner_id == user.id))
    if agent_ids:
        await session.execute(delete(AgentVersion).where(AgentVersion.agent_id.in_(agent_ids)))
    await session.execute(delete(Project).where(Project.owner_id == user.id))
    # The audit trail keeps what happened, not who the deleted person was.
    await session.execute(
        update(AuditEvent)
        .where(AuditEvent.actor_id == user.id)
        .values(actor_username=None, ip=None)
    )
    await session.execute(delete(ProviderConnection).where(ProviderConnection.owner_id == user.id))
    await session.execute(delete(PersonalTemplate).where(PersonalTemplate.owner_id == user.id))
    await session.execute(delete(UserPreferences).where(UserPreferences.user_id == user.id))
    await session.execute(delete(DraftApproval).where(DraftApproval.owner_id == user.id))
    await session.execute(delete(AgentDraft).where(AgentDraft.owner_id == user.id))
    await session.execute(delete(IdempotencyRecord).where(IdempotencyRecord.owner_id == user.id))
    await session.execute(delete(User).where(User.id == user.id))
    await session.commit()
    for agent_id in agent_ids:
        await delete_scope(agent_id)
    for connection_id in connection_ids:
        await delete_scope(provider_scope(connection_id))
    return Response(status_code=204)
