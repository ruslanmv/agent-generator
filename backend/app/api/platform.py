"""What this server can do, starter templates, usage and account."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import timedelta
from typing import Annotated, Any, Literal

from agent_generator import __version__ as ENGINE_VERSION
from agent_generator.agent_runtime import RUNTIME_VERSION
from agent_generator.agent_runtime.knowledge import SUPPORTED_EXTENSIONS
from agent_generator.agent_runtime.tools import TOOL_CATALOG
from agent_generator.application.runtime_project import RUNNABLE_FRAMEWORK
from agent_generator.domain.project_spec import FrameworkChoice, ProjectSpec
from agent_generator.starter_templates import get_template, list_templates
from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import __version__
from app.db.base import utcnow
from app.db.models.audit import AuditEvent
from app.db.models.platform import AgentVersion, KnowledgeFile, ProviderConnection
from app.db.models.project import Project
from app.db.models.run import OPEN_STATES, Run
from app.db.models.user import User
from app.db.session import get_session
from app.errors import ApiError
from app.secrets import delete_scope, provider_scope
from app.security.deps import get_current_user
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


class PublishTargetOut(BaseModel):
    id: str
    name: str
    description: str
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


def _isolation() -> str:
    import os

    if os.name == "posix":
        return (
            "Each run is a separate operating-system process with a scrubbed environment, "
            "a private temporary directory and CPU, memory and file-size limits. It is not a "
            "container or virtual-machine sandbox."
        )
    return (
        "Each run is a separate operating-system process with a scrubbed environment and a "
        "private temporary directory. Resource limits are not enforced on this operating system."
    )


@router.get("/capabilities", response_model=CapabilitiesOut)
async def capabilities(settings: Annotated[Settings, Depends(get_settings)]) -> CapabilitiesOut:
    """What this server supports. The web app shows only what is listed as available."""
    execution = settings.worker_mode != "off"
    targets = [
        PublishTargetOut(
            id="api",
            name="API endpoint",
            description="Call the agent over HTTPS with its own key.",
            available=execution,
            reason=None if execution else "Running agents is switched off on this server.",
        ),
        PublishTargetOut(
            id="download",
            name="Download project",
            description="A ZIP with source, tests, Dockerfile and manifest to run anywhere.",
            available=True,
        ),
        PublishTargetOut(
            id="matrixhub",
            name="MatrixHub",
            description="List the agent in the MatrixHub catalogue.",
            available=False,
            reason="Publishing to MatrixHub is not available in this release.",
        ),
    ]
    return CapabilitiesOut(
        version=__version__,
        engine_version=ENGINE_VERSION,
        runtime_version=RUNTIME_VERSION,
        auth_mode=settings.auth_mode,
        execution_enabled=execution,
        isolation=_isolation(),
        frameworks=[
            FrameworkOut(id=f.value, support="run" if f == RUNNABLE_FRAMEWORK else "export")
            for f in FrameworkChoice
        ],
        tools=[
            ToolOut(
                name=tool.name,
                title=tool.title,
                description=tool.description,
                parameters=tool.parameters,
                returns=tool.returns,
                network=tool.network,
                writes=tool.writes,
                requires_approval=tool.requires_approval,
                needs_knowledge=tool.needs_knowledge,
                credentials=list(tool.credentials),
                restrictions=tool.restrictions,
            )
            for tool in TOOL_CATALOG.values()
        ],
        knowledge_types=[e.lstrip(".") for e in SUPPORTED_EXTENSIONS],
        publish_targets=targets,
        limits=LimitsOut(
            max_agents=settings.max_agents_per_user,
            max_runs_per_day=settings.max_runs_per_day,
            max_concurrent_runs=settings.max_concurrent_runs_per_user,
            max_upload_bytes=settings.max_upload_bytes,
            max_knowledge_files=settings.max_knowledge_files_per_agent,
            max_knowledge_bytes=settings.max_knowledge_bytes_per_agent,
            max_input_chars=settings.max_input_chars,
            run_timeout_seconds=settings.run_timeout_seconds_max,
        ),
        managed_models=settings.managed_llm_enabled,
        local_models_allowed=settings.private_model_urls_allowed,
        marketplace_available=settings.matrix_hub_url is not None,
    )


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
    confirm: Annotated[str, Query(description="Must be the word 'delete'.")],
) -> Response:
    """Permanently delete the account and everything it owns.

    Agents, versions, runs, documents, model connections and stored secrets are
    removed. In local mode the built-in user is recreated empty on the next request.
    """
    if confirm != "delete":
        raise ApiError(422, "confirmation_required", "Add confirm=delete to delete the account.")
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
    await session.execute(delete(User).where(User.id == user.id))
    await session.commit()
    for agent_id in agent_ids:
        await delete_scope(agent_id)
    for connection_id in connection_ids:
        await delete_scope(provider_scope(connection_id))
    return Response(status_code=204)
