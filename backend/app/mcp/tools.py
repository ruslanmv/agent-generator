"""The MCP tool registry: definitions, handlers and invocation.

Handlers call the shared services in :mod:`app.services` with the authenticated user
loaded from the :class:`~app.mcp.principal.Principal` — the same code paths as the
REST API, the same ownership checks (another user's resource is *not found*), the
same limits and the same error codes.

Annotations describe actual behaviour and are hints for clients, never authorization:

* ``agent_plan`` persists a draft and may call a model provider (open world).
* ``agent_create`` writes, but is idempotent per ``idempotency_key``.
* ``agent_export`` writes an audit record; it returns metadata, not archive bytes.
* ``agent_list_models`` contacts a provider only when ``refresh`` is requested.

Not exposed (by design): deletion, secrets, provider credential registration, runtime
approval decisions, arbitrary code execution, Matrix filesystem tools. Not implemented
yet: ``agent_run``, ``agent_run_status``, ``agent_cancel_run`` (M3), ``agent_update``,
``agent_publish`` (later).
"""

from __future__ import annotations

import base64
import binascii
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import anyio
import structlog
from agent_generator.application.runtime_planning import PlanOutcome
from agent_generator.starter_templates import STARTER_TEMPLATES, instantiate, list_templates
from pydantic import BaseModel, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.audit import AuditEvent
from app.db.models.user import User
from app.db.session import get_sessionmaker
from app.errors import ApiError
from app.mcp import schemas as s
from app.mcp.errors import ToolFailure, internal_error
from app.mcp.principal import SCOPE_EXPORT, SCOPE_PLAN, SCOPE_READ, SCOPE_WRITE, Principal
from app.services import agents as agent_service
from app.services import catalog, drafts, exports, model_gateway, planning
from app.settings import Settings, get_settings

log = structlog.get_logger("mcp")

MILESTONE = "M1"
NOT_IMPLEMENTED = [
    "agent_run",
    "agent_run_status",
    "agent_cancel_run",
    "agent_update",
    "agent_publish",
]


@dataclass
class ToolContext:
    principal: Principal
    user: User
    session: AsyncSession
    settings: Settings
    request_id: str

    def studio(self, path: str) -> str:
        """A Studio link from the configured public origin — never from request headers."""
        return self.settings.public_url.rstrip("/") + path


Handler = Callable[[ToolContext, Any], Awaitable[s.ToolOutput]]


@dataclass(frozen=True)
class ToolDef:
    name: str
    title: str
    description: str
    input_model: type[BaseModel]
    output_model: type[s.ToolOutput]
    scope: str | None
    read_only: bool
    destructive: bool
    idempotent: bool
    open_world: bool
    handler: Handler


@dataclass(frozen=True)
class ToolOutcome:
    ok: bool
    structured: dict[str, Any]
    text: str


class UnknownTool(Exception):
    pass


# ── handlers ─────────────────────────────────────────────────────────


async def _capabilities(ctx: ToolContext, _: s.NoInput) -> s.CapabilitiesOutput:
    data = catalog.capabilities(ctx.settings)
    return s.CapabilitiesOutput(
        server_version=data["version"],
        engine_version=data["engine_version"],
        runtime_version=data["runtime_version"],
        execution_enabled=data["execution_enabled"],
        frameworks=data["frameworks"],
        tools=data["tools"],
        knowledge_types=data["knowledge_types"],
        limits=data["limits"],
        gateway=s.GatewayInfo(
            milestone=MILESTONE,
            tools=list(REGISTRY),
            not_implemented=NOT_IMPLEMENTED,
            draft_ttl_seconds=ctx.settings.draft_ttl_seconds,
        ),
    )


async def _templates(_ctx: ToolContext, _: s.NoInput) -> s.TemplatesOutput:
    return s.TemplatesOutput(templates=[s.TemplateSummary(**t) for t in list_templates()])


async def _profile(ctx: ToolContext, _: s.NoInput) -> s.ProfileOutput:
    return s.ProfileOutput(
        account_id=ctx.user.id,
        display_name=ctx.user.username,
        auth_mode=ctx.settings.auth_mode,
        client_id=ctx.principal.client_id,
    )


async def _list_models(ctx: ToolContext, args: s.ListModelsInput) -> s.ModelsOutput:
    if args.refresh and not args.connection_id:
        raise ToolFailure(
            "connection_required",
            "Pass connection_id to refresh one connection's models.",
            status=422,
        )
    items: list[s.ModelConnection] = []
    managed = model_gateway.managed_connection(ctx.settings)
    if managed is not None:
        items.append(
            s.ModelConnection(
                id=managed.id,
                name=managed.name,
                kind="managed",
                default_model=ctx.settings.managed_llm_models[0],
                models=list(ctx.settings.managed_llm_models),
                models_source="managed",
                ready=None,
                last_tested_at=None,
                has_key=bool(managed.api_key),
            )
        )
    for row in await model_gateway.list_connection_rows(ctx.session, ctx.user.id):
        test = row.last_test or {}
        if test.get("models"):
            models, source = [str(m) for m in test["models"]][:100], "last_test"
        elif row.default_model:
            models, source = [row.default_model], "default_model"
        else:
            models, source = [], "none"
        items.append(
            s.ModelConnection(
                id=row.id,
                name=row.name,
                kind=row.kind,
                default_model=row.default_model,
                models=models,
                models_source=source,  # type: ignore[arg-type]
                ready=test.get("ok") if test else None,
                last_tested_at=test.get("tested_at") if test else None,
                has_key=row.has_key,
            )
        )
    if args.connection_id:
        items = [item for item in items if item.id == args.connection_id]
        if not items:
            raise ApiError(404, "connection_not_found", "That model connection does not exist.")
    refreshed = False
    if args.refresh and args.connection_id:
        connection = await model_gateway.resolve_connection(
            ctx.session, ctx.user.id, args.connection_id
        )
        live = await model_gateway.list_models(connection)
        items[0] = items[0].model_copy(update={"models": live[:100], "models_source": "live"})
        refreshed = True
    return s.ModelsOutput(connections=items, refreshed=refreshed)


def _encode_cursor(updated_at: datetime, agent_id: str) -> str:
    raw = json.dumps({"u": updated_at.isoformat(), "i": agent_id}).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _decode_cursor(cursor: str) -> tuple[datetime, str]:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        data = json.loads(raw)
        return datetime.fromisoformat(str(data["u"])), str(data["i"])
    except (binascii.Error, ValueError, KeyError, TypeError) as exc:
        raise ToolFailure("invalid_arguments", "cursor is not valid.", status=422) from exc


async def _list_agents(ctx: ToolContext, args: s.ListAgentsInput) -> s.AgentListOutput:
    after = _decode_cursor(args.cursor) if args.cursor else None
    rows = await agent_service.list_agents(
        ctx.session, ctx.user, q=args.query, limit=args.limit + 1, after=after
    )
    page, more = rows[: args.limit], len(rows) > args.limit
    agents = [
        s.AgentSummary(
            **{
                k: v
                for k, v in agent_service.agent_summary(agent, version).items()
                if k in s.AgentSummary.model_fields
            },
            studio_url=ctx.studio(f"/projects/{agent.id}"),
        )
        for agent, version in page
    ]
    last = page[-1][0] if page else None
    cursor = _encode_cursor(last.updated_at, last.id) if more and last is not None else None
    return s.AgentListOutput(agents=agents, next_cursor=cursor)


async def _get_agent(ctx: ToolContext, args: s.GetAgentInput) -> s.AgentOutput:
    agent = await agent_service.get_agent(ctx.session, ctx.user, args.agent_id)
    detail = await agent_service.describe_agent(ctx.session, ctx.user, agent)
    if args.version is None:
        if detail["current_version"] is None:
            raise ApiError(409, "agent_has_no_version", "This agent has no specification to show.")
        version = detail["current_version"]
    else:
        version = agent_service.version_detail(
            await agent_service.get_version(ctx.session, agent, args.version)
        )
    spec, redacted = drafts.redact_spec(version["spec"])
    return s.AgentOutput(
        id=agent.id,
        name=agent.name,
        description=detail["description"],
        framework=str(version["spec"].get("framework") or agent.framework),
        runnable=bool(version["runnable"]),
        published=detail["published"],
        version=version["number"],
        latest_version=detail["version"],
        spec_hash=version["spec_hash"],
        spec=spec,
        redacted_fields=redacted,
        planner=version["planner"],
        created_at=version["created_at"],
        connection=detail["connection"],
        setup_needed=detail["setup_needed"],
        secrets_required=detail["secrets_required"],
        secrets_missing=[n for n in detail["secrets_required"] if n not in detail["secrets_set"]],
        knowledge_files=detail["knowledge_files"],
        tools=[s.ToolGrant(**g) for g in drafts.tool_grants(version["spec"])],
        studio_url=ctx.studio(f"/projects/{agent.id}"),
    )


async def _plan(ctx: ToolContext, args: s.PlanInput) -> s.PlanOutput:
    if (args.goal is None) == (args.template_id is None):
        raise ToolFailure(
            "goal_or_template_required", "Send either a goal or a template_id.", status=422
        )
    template_id: str | None = None
    if args.template_id is not None:
        if args.template_id not in STARTER_TEMPLATES:
            raise ApiError(404, "template_not_found", "That template does not exist.")
        if args.planner == "model":
            raise ToolFailure(
                "planner_not_applicable",
                "A template is instantiated as is; use planner 'auto' with a template.",
                status=422,
            )
        template_id = args.template_id
        spec = instantiate(template_id, model=(args.model or "").strip())
        outcome = PlanOutcome(
            spec=spec,
            planner="template",
            detail=f"Instantiated the starter template '{template_id}'.",
        )
    else:
        assert args.goal is not None
        outcome = await planning.plan(
            ctx.session,
            ctx.user,
            prompt=args.goal,
            planner=args.planner,
            connection_id=args.connection_id,
            model=args.model,
        )
    draft = await drafts.create_draft(
        ctx.session,
        ctx.user,
        outcome,
        connection_id=args.connection_id,
        template_id=template_id,
        source="mcp",
        client_id=ctx.principal.client_id,
    )
    view = await drafts.review(ctx.session, ctx.user, draft)
    return s.PlanOutput(
        draft_id=draft.id,
        spec_hash=draft.spec_hash,
        state=draft.state,
        planner=draft.planner,  # type: ignore[arg-type]
        planner_detail=view["planner_detail"],
        name=outcome.spec.name,
        description=outcome.spec.description,
        model=view["model"],
        connection_id=draft.connection_id,
        runnable=view["runnable"],
        warnings=view["warnings"],
        errors=view["errors"],
        tools=[s.ToolGrant(**g) for g in view["tools"]],
        permissions=s.Permissions(**view["permissions"]),
        approval_required=True,
        review_url=ctx.studio(f"/review/{draft.id}"),
        expires_at=view["expires_at"],
        usage=outcome.usage,
    )


async def _validate(ctx: ToolContext, args: s.ValidateInput) -> s.ValidateOutput:
    draft = await drafts.get_draft(ctx.session, ctx.user, args.draft_id)
    report = await drafts.validate(ctx.session, ctx.user, draft)
    return s.ValidateOutput(**report, review_url=ctx.studio(f"/review/{draft.id}"))


async def _create(ctx: ToolContext, args: s.CreateInput) -> s.CreateOutput:
    # The create runs in its own transaction(s); end this read transaction first.
    await ctx.session.commit()
    result = await drafts.create_agent_from_draft(
        get_sessionmaker(),
        ctx.user.id,
        draft_id=args.draft_id,
        approved_hash=args.approved_hash,
        approval_ref=args.approval_ref,
        idempotency_key=args.idempotency_key,
    )
    return s.CreateOutput(
        **{k: v for k, v in result.items() if k in s.CreateOutput.model_fields},
        studio_url=ctx.studio(f"/projects/{result['agent_id']}"),
    )


async def _export(ctx: ToolContext, args: s.ExportInput) -> s.ExportOutput:
    agent = await agent_service.get_agent(ctx.session, ctx.user, args.agent_id)
    row = await agent_service.get_version(ctx.session, agent, args.version, with_files=True)
    archive = await exports.build_archive(ctx.session, agent, row, include_knowledge=False)
    return s.ExportOutput(
        agent_id=agent.id,
        version=archive.version,
        spec_hash=archive.spec_hash,
        filename=archive.filename,
        archive_sha256=archive.sha256,
        size_bytes=len(archive.data),
        file_count=archive.file_count,
        includes_knowledge=False,
        includes_secrets=False,
        download_url=ctx.studio(f"/export/{agent.id}?version={archive.version}"),
    )


# ── registry ─────────────────────────────────────────────────────────


def _tool(
    name: str,
    title: str,
    description: str,
    input_model: type[BaseModel],
    output_model: type[s.ToolOutput],
    handler: Handler,
    *,
    scope: str | None,
    read_only: bool,
    idempotent: bool,
    open_world: bool = False,
    destructive: bool = False,
) -> ToolDef:
    return ToolDef(
        name=name,
        title=title,
        description=description,
        input_model=input_model,
        output_model=output_model,
        scope=scope,
        read_only=read_only,
        destructive=destructive,
        idempotent=idempotent,
        open_world=open_world,
        handler=handler,
    )


_TOOLS = [
    _tool(
        "agent_capabilities",
        "Server capabilities",
        "What this Agent Generator server supports: frameworks that run here or export only, "
        "the reviewed agent tool catalogue with permission flags, limits, and which MCP tools "
        "exist. Static metadata.",
        s.NoInput,
        s.CapabilitiesOutput,
        _capabilities,
        scope=None,
        read_only=True,
        idempotent=True,
    ),
    _tool(
        "agent_list_templates",
        "Starter templates",
        "Starter agent templates with what each needs (documents, network, credentials). "
        "Use a template id with agent_plan.",
        s.NoInput,
        s.TemplatesOutput,
        _templates,
        scope=None,
        read_only=True,
        idempotent=True,
    ),
    _tool(
        "agent_get_profile",
        "Connected account",
        "The account this connection acts for: stable account id and display name.",
        s.NoInput,
        s.ProfileOutput,
        _profile,
        scope=SCOPE_READ,
        read_only=True,
        idempotent=True,
    ),
    _tool(
        "agent_list_models",
        "Model connections",
        "The account's model connections and known models, with readiness from the last "
        "diagnostics run. Never returns keys or endpoints. With refresh=true and a "
        "connection_id, asks that provider for its live model list.",
        s.ListModelsInput,
        s.ModelsOutput,
        _list_models,
        scope=SCOPE_READ,
        read_only=True,
        idempotent=True,
        open_world=True,
    ),
    _tool(
        "agent_list",
        "List agents",
        "The account's agents, most recently changed first. Paginate with next_cursor.",
        s.ListAgentsInput,
        s.AgentListOutput,
        _list_agents,
        scope=SCOPE_READ,
        read_only=True,
        idempotent=True,
    ),
    _tool(
        "agent_get",
        "Get an agent",
        "One agent: its approved specification (credential-looking values redacted), "
        "version, spec hash, tool grants and what setup is still needed in Studio.",
        s.GetAgentInput,
        s.AgentOutput,
        _get_agent,
        scope=SCOPE_READ,
        read_only=True,
        idempotent=True,
    ),
    _tool(
        "agent_plan",
        "Plan an agent (draft)",
        "Design an agent from a goal (or a starter template) and save it as a draft for "
        "review. Creates no agent. May call the chosen model provider (cost possible). "
        "Returns draft_id, spec_hash and review_url: the person must open review_url in "
        "Studio and approve the exact hash before agent_create can succeed. A model failure "
        "is returned as an error, never replaced by another planner.",
        s.PlanInput,
        s.PlanOutput,
        _plan,
        scope=SCOPE_PLAN,
        read_only=False,
        idempotent=False,
        open_world=True,
    ),
    _tool(
        "agent_validate",
        "Validate a draft",
        "Re-check a draft now: hash integrity, runnability, model connection and expiry.",
        s.ValidateInput,
        s.ValidateOutput,
        _validate,
        scope=SCOPE_PLAN,
        read_only=True,
        idempotent=True,
    ),
    _tool(
        "agent_create",
        "Create an approved agent",
        "Create the agent from a draft a person approved in Studio. Needs the draft's "
        "spec_hash, the approval reference the person received, and an idempotency_key "
        "(retrying with the same key and arguments returns the same agent). Approval cannot "
        "be granted through this connection.",
        s.CreateInput,
        s.CreateOutput,
        _create,
        scope=SCOPE_WRITE,
        read_only=False,
        idempotent=True,
    ),
    _tool(
        "agent_export",
        "Export metadata",
        "Metadata of the downloadable project for an agent version: file name, size, "
        "archive SHA-256 and spec hash, plus the Studio link to download it (sign-in "
        "required). Returns no archive bytes, documents or secrets. Records an audit entry.",
        s.ExportInput,
        s.ExportOutput,
        _export,
        scope=SCOPE_EXPORT,
        read_only=False,
        idempotent=True,
    ),
]

REGISTRY: dict[str, ToolDef] = {tool.name: tool for tool in _TOOLS}


# ── invocation ───────────────────────────────────────────────────────


def _validation_problems(exc: ValidationError) -> list[dict[str, str]]:
    return [
        {
            "field": ".".join(str(p) for p in err.get("loc", ())),
            "message": str(err.get("msg", "invalid")),
        }
        for err in exc.errors()
    ]


async def _audit(principal: Principal, tool: ToolDef, status: int, request_id: str) -> None:
    try:
        async with get_sessionmaker()() as session:
            session.add(
                AuditEvent(
                    actor_id=principal.user_id,
                    actor_username=None,
                    method="MCP",
                    path=f"/mcp/tools/{tool.name}",
                    status_code=status,
                    request_id=request_id[:36],
                    ip=None,
                    user_agent=f"mcp:{principal.via}:{principal.client_id}"[:512],
                )
            )
            await session.commit()
    except Exception:  # pragma: no cover - audit must not break the tool call
        log.exception("mcp.audit_failed", tool=tool.name)


async def invoke(
    name: str, arguments: dict[str, Any] | None, principal: Principal, request_id: str
) -> ToolOutcome:
    """Validate, authorise and run one tool call. Raises :class:`UnknownTool`."""
    tool = REGISTRY.get(name)
    if tool is None:
        raise UnknownTool(name)
    settings = get_settings()
    status = 200
    try:
        try:
            args = tool.input_model.model_validate(arguments or {})
        except ValidationError as exc:
            problems = _validation_problems(exc)
            where = f" ({problems[0]['field']})" if problems and problems[0]["field"] else ""
            raise ToolFailure(
                "invalid_arguments",
                f"{problems[0]['message'] if problems else 'Invalid arguments'}{where}",
                status=422,
                details=problems,
            ) from exc
        if not principal.allows(tool.scope):
            raise ToolFailure(
                "insufficient_scope", f"This tool needs the '{tool.scope}' scope.", status=403
            )
        with anyio.fail_after(settings.mcp_tool_timeout_seconds):
            async with get_sessionmaker()() as session:
                try:
                    user = await session.get(User, principal.user_id)
                    if user is None or user.disabled:
                        raise ToolFailure(
                            "authentication_required",
                            "This account is no longer available.",
                            status=401,
                        )
                    ctx = ToolContext(principal, user, session, settings, request_id)
                    output = await tool.handler(ctx, args)
                    await session.commit()
                except BaseException:
                    await session.rollback()
                    raise
        structured = output.model_dump(mode="json")
        log.info("mcp.tool", tool=name, user_id=principal.user_id, ok=True)
        return ToolOutcome(True, structured, output.text())
    except ToolFailure as failure:
        status = failure.status
        return _failed(name, principal, failure, request_id)
    except ApiError as exc:
        status = exc.status_code
        return _failed(name, principal, ToolFailure.from_api_error(exc), request_id)
    except TimeoutError:
        status = 504
        timed_out = ToolFailure(
            "timeout",
            f"The tool did not finish within {settings.mcp_tool_timeout_seconds} seconds.",
            status=504,
        )
        return _failed(name, principal, timed_out, request_id)
    except Exception:
        status = 500
        log.exception("mcp.tool_crashed", tool=name, request_id=request_id)
        return _failed(name, principal, internal_error(), request_id)
    finally:
        if not tool.read_only:
            await _audit(principal, tool, status, request_id)


def _failed(name: str, principal: Principal, failure: ToolFailure, request_id: str) -> ToolOutcome:
    log.info("mcp.tool", tool=name, user_id=principal.user_id, ok=False, code=failure.code)
    return ToolOutcome(False, failure.payload(request_id), failure.text(request_id))
