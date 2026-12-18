"""Runs: start, chat, follow, cancel, retry, approve.

Events are read from the database, so a client can reconnect (or connect to a
different API replica) and resume from the last sequence number it saw.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import iso, utcnow
from app.db.models.platform import AgentVersion, RunApproval
from app.db.models.project import Project
from app.db.models.run import OPEN_STATES, TERMINAL_STATES, WAITING, Run, RunEvent
from app.db.models.user import User
from app.db.session import get_session, get_sessionmaker
from app.errors import ApiError
from app.security.deps import get_current_user
from app.security.ratelimit import limiter
from app.services import agents as agent_service
from app.services import execution
from app.settings import get_settings

router = APIRouter(prefix="/api/v1", tags=["runs"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_session)]

RunStatus = Literal[
    "queued",
    "preparing",
    "running",
    "waiting_for_approval",
    "succeeded",
    "failed",
    "cancelled",
    "timed_out",
    "pending",
]

RunKind = Literal["run", "chat", "api", "test"]


class RunOptions(BaseModel):
    """How a run is started: which version, and whether external writes are allowed."""

    expected_version: int | None = Field(
        default=None,
        ge=1,
        description=(
            "Refuse with 409 version_mismatch unless this is the agent's current version "
            "(checked before the run is queued)."
        ),
    )
    version: int | None = Field(
        default=None,
        ge=1,
        description="Run this exact version instead of the current one.",
    )
    dry_run: bool = Field(
        default=False,
        description=(
            "Refuse every tool that changes external systems. Nothing is sent and no "
            "approval is requested; read-only tools still run."
        ),
    )


class RunIn(RunOptions):
    input: str = Field(min_length=1, description="What the agent should work on.")


class ChatIn(BaseModel):
    message: str = Field(min_length=1)
    conversation_id: str | None = Field(default=None, max_length=36)
    expected_version: int | None = Field(
        default=None,
        ge=1,
        description="Refuse with 409 version_mismatch unless this is the current version.",
    )


class RunError(BaseModel):
    code: str
    message: str


class UsageOut(BaseModel):
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    total_tokens: int | None = None
    model_calls: int | None = None
    #: False when the provider did not report token counts (they are then unknown, not zero).
    measured: bool | None = None


class CitationOut(BaseModel):
    n: int
    kind: str | None = None
    title: str | None = None
    ref: str | None = None
    locator: str | None = None
    cited: bool | None = None


class ApprovalOut(BaseModel):
    id: str
    tool: str
    task_id: str | None
    arguments: dict[str, Any]
    status: str
    reason: str | None
    created_at: str


class RunOut(BaseModel):
    id: str
    agent_id: str
    agent_name: str
    version: int | None
    kind: str
    status: RunStatus
    input: str
    output: str | None
    error: RunError | None
    usage: UsageOut | None
    citations: list[CitationOut]
    tool_calls: int
    model: str | None
    conversation_id: str | None
    retry_of: str | None
    #: Tools that change external systems were refused in this run.
    dry_run: bool
    created_at: str
    started_at: str | None
    finished_at: str | None
    duration_ms: int | None
    approvals: list[ApprovalOut]


class EventOut(BaseModel):
    seq: int
    type: str
    at: str
    data: dict[str, Any]


class EventsOut(BaseModel):
    events: list[EventOut]
    #: Status of the run when the events were read.
    status: RunStatus
    done: bool


class ConversationOut(BaseModel):
    conversation_id: str
    turns: int
    started_at: str
    last_at: str
    preview: str


class ConversationDetailOut(BaseModel):
    conversation_id: str
    runs: list[RunOut]


class ApprovalIn(BaseModel):
    approved: bool
    reason: str | None = Field(default=None, max_length=500)


# ── helpers ──────────────────────────────────────────────────────────


async def _load_run(session: AsyncSession, user: User, run_id: str) -> Run:
    run = await session.get(Run, run_id)
    if run is None or run.owner_id != user.id:
        raise ApiError(404, "run_not_found", "That run does not exist.")
    return run


async def _serialize(
    session: AsyncSession, runs: list[Run], *, with_approvals: bool = True
) -> list[RunOut]:
    if not runs:
        return []
    version_ids = {r.version_id for r in runs if r.version_id}
    numbers: dict[str, int] = {}
    if version_ids:
        rows = await session.execute(
            select(AgentVersion.id, AgentVersion.number).where(AgentVersion.id.in_(version_ids))
        )
        numbers = {version_id: number for version_id, number in rows.all()}
    approvals: dict[str, list[ApprovalOut]] = {}
    if with_approvals:
        waiting = [r.id for r in runs if r.status == WAITING or len(runs) == 1]
        if waiting:
            rows2 = (
                (
                    await session.execute(
                        select(RunApproval)
                        .where(RunApproval.run_id.in_(waiting))
                        .order_by(RunApproval.created_at)
                    )
                )
                .scalars()
                .all()
            )
            for row in rows2:
                approvals.setdefault(row.run_id, []).append(
                    ApprovalOut(
                        id=row.request_id,
                        tool=row.tool,
                        task_id=row.task_id,
                        arguments=row.arguments,
                        status=row.status,
                        reason=row.reason,
                        created_at=iso(row.created_at) or "",
                    )
                )
    out: list[RunOut] = []
    for run in runs:
        result = run.result or {}
        duration = None
        if run.started_at and run.finished_at:
            duration = int((run.finished_at - run.started_at).total_seconds() * 1000)
        out.append(
            RunOut(
                id=run.id,
                agent_id=run.project_id,
                agent_name=run.project.name,
                version=numbers.get(run.version_id or ""),
                kind=run.kind,
                status=run.status,  # type: ignore[arg-type]
                input=run.prompt or "",
                output=run.output,
                error=(
                    RunError(
                        code=run.error_code or "run_failed", message=run.error or "The run failed."
                    )
                    if run.status in ("failed", "timed_out", "cancelled")
                    and (run.error or run.error_code)
                    else None
                ),
                usage=UsageOut(**run.usage) if run.usage else None,
                citations=[CitationOut(**_citation(c)) for c in result.get("citations") or []],
                tool_calls=int(result.get("tool_calls") or 0),
                model=run.model,
                conversation_id=run.conversation_id,
                retry_of=run.retry_of,
                dry_run=bool(run.dry_run),
                created_at=iso(run.created_at) or "",
                started_at=iso(run.started_at),
                finished_at=iso(run.finished_at),
                duration_ms=duration,
                approvals=approvals.get(run.id, []),
            )
        )
    return out


def _citation(raw: dict[str, Any]) -> dict[str, Any]:
    return {
        "n": int(raw.get("n") or 0),
        "kind": raw.get("kind"),
        "title": raw.get("title"),
        "ref": raw.get("ref"),
        "locator": raw.get("locator"),
        "cited": raw.get("cited"),
    }


async def _one(session: AsyncSession, run: Run) -> RunOut:
    return (await _serialize(session, [run]))[0]


async def resolve_run_version(
    session: AsyncSession,
    agent: Project,
    *,
    expected_version: int | None = None,
    version: int | None = None,
) -> AgentVersion:
    """The version a new run will execute, after the optional expected-version check.

    The check happens before the run is queued. The run row then stores the version id and
    the worker loads the specification by that id, so a run never executes a version other
    than the one checked here, even if the agent is edited while it waits in the queue.
    """
    current = await agent_service.get_version(session, agent)
    if expected_version is not None and current.number != expected_version:
        raise ApiError(
            409,
            "version_mismatch",
            f"This agent is now at version {current.number}, not version {expected_version}. "
            "Reload it and try again.",
            details={"current_version": current.number, "expected_version": expected_version},
        )
    if version is None or version == current.number:
        return current
    return await agent_service.get_version(session, agent, version)


async def queue_run(
    session: AsyncSession,
    user: User,
    agent_id: str,
    text: str,
    *,
    kind: str,
    conversation_id: str | None = None,
    retry_of: str | None = None,
    expected_version: int | None = None,
    version: int | None = None,
    dry_run: bool = False,
    link: Callable[[Run], None] | None = None,
) -> RunOut:
    """Check ownership, limits and version, queue the run and commit.

    ``link`` is called with the new run before the commit, so a caller can record a
    reference to it (a test case's latest run) in the same transaction.
    """
    limiter.check(f"runs:{user.id}", get_settings().rate_limit_runs_per_minute)
    agent = await agent_service.get_agent(session, user, agent_id)
    pinned = await resolve_run_version(
        session, agent, expected_version=expected_version, version=version
    )
    if conversation_id is not None:
        owned = (
            await session.execute(
                select(Run.id)
                .where(
                    Run.conversation_id == conversation_id,
                    Run.project_id == agent.id,
                    Run.owner_id == user.id,
                )
                .limit(1)
            )
        ).first()
        if owned is None:
            raise ApiError(404, "conversation_not_found", "That conversation does not exist.")
    run = await execution.enqueue_run(
        session,
        user,
        agent,
        pinned,
        text=text,
        kind=kind,
        conversation_id=conversation_id,
        retry_of=retry_of,
        dry_run=dry_run,
    )
    if link is not None:
        link(run)
    await session.commit()
    execution.nudge()
    await session.refresh(run)
    return await _one(session, run)


# ── start ────────────────────────────────────────────────────────────


@router.post("/agents/{agent_id}/runs", response_model=RunOut, status_code=202)
async def start_run(agent_id: str, body: RunIn, user: CurrentUser, session: Db) -> RunOut:
    """Queue a run of the agent's current version (or of ``version``).

    Follow it with the events endpoints.
    """
    return await queue_run(
        session,
        user,
        agent_id,
        body.input,
        kind="run",
        expected_version=body.expected_version,
        version=body.version,
        dry_run=body.dry_run,
    )


@router.post("/agents/{agent_id}/chat", response_model=RunOut, status_code=202)
async def chat(agent_id: str, body: ChatIn, user: CurrentUser, session: Db) -> RunOut:
    """Send a chat message to the real agent. Earlier turns of the conversation are its memory."""
    return await queue_run(
        session,
        user,
        agent_id,
        body.message,
        kind="chat",
        conversation_id=body.conversation_id,
        expected_version=body.expected_version,
    )


@router.get("/agents/{agent_id}/conversations", response_model=list[ConversationOut])
async def list_conversations(
    agent_id: str, user: CurrentUser, session: Db
) -> list[ConversationOut]:
    agent = await agent_service.get_agent(session, user, agent_id)
    rows = (
        await session.execute(
            select(
                Run.conversation_id,
                func.count(),
                func.min(Run.created_at),
                func.max(Run.created_at),
            )
            .where(
                Run.project_id == agent.id,
                Run.owner_id == user.id,
                Run.conversation_id.is_not(None),
            )
            .group_by(Run.conversation_id)
            .order_by(func.max(Run.created_at).desc())
            .limit(50)
        )
    ).all()
    out: list[ConversationOut] = []
    for conversation_id, turns, first, last in rows:
        if conversation_id is None:  # excluded by the query; narrows the type
            continue
        preview = (
            await session.execute(
                select(Run.prompt)
                .where(Run.conversation_id == conversation_id, Run.project_id == agent.id)
                .order_by(Run.created_at)
                .limit(1)
            )
        ).scalar_one_or_none()
        out.append(
            ConversationOut(
                conversation_id=conversation_id,
                turns=int(turns),
                started_at=iso(first) or "",
                last_at=iso(last) or "",
                preview=(preview or "")[:140],
            )
        )
    return out


@router.get(
    "/agents/{agent_id}/conversations/{conversation_id}", response_model=ConversationDetailOut
)
async def get_conversation(
    agent_id: str, conversation_id: str, user: CurrentUser, session: Db
) -> ConversationDetailOut:
    agent = await agent_service.get_agent(session, user, agent_id)
    runs = list(
        (
            await session.execute(
                select(Run)
                .where(
                    Run.conversation_id == conversation_id,
                    Run.project_id == agent.id,
                    Run.owner_id == user.id,
                )
                .order_by(Run.created_at)
            )
        )
        .scalars()
        .all()
    )
    if not runs:
        raise ApiError(404, "conversation_not_found", "That conversation does not exist.")
    return ConversationDetailOut(
        conversation_id=conversation_id, runs=await _serialize(session, runs)
    )


# ── inspect ──────────────────────────────────────────────────────────


def _parse_when(value: str, *, name: str, end: bool) -> datetime:
    """An ISO date or date-time as naive UTC (the storage convention).

    A date alone means the start of that day (UTC); as the end of a range it includes the
    whole day.
    """
    text = value.strip()
    try:
        if len(text) == 10:
            day = date.fromisoformat(text)
            start = datetime(day.year, day.month, day.day)
            return start + timedelta(days=1) if end else start
        moment = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ApiError(
            422,
            "invalid_date",
            f"'{name}' must be an ISO date (2026-12-31) or date-time (2026-12-31T08:00:00Z).",
        ) from exc
    if moment.tzinfo is not None:
        moment = moment.astimezone(UTC).replace(tzinfo=None)
    return moment


def _contains(text: str) -> str:
    """A LIKE pattern that matches ``text`` literally (``%`` and ``_`` are escaped)."""
    escaped = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


@router.get("/runs", response_model=list[RunOut])
async def list_runs(
    user: CurrentUser,
    session: Db,
    agent_id: Annotated[str | None, Query()] = None,
    status: Annotated[RunStatus | None, Query()] = None,
    active: Annotated[bool, Query(description="Only runs that have not finished.")] = False,
    kind: Annotated[RunKind | None, Query(description="run, chat, api or test.")] = None,
    q: Annotated[
        str | None,
        Query(max_length=200, description="Text to find in the run's input or output."),
    ] = None,
    since: Annotated[
        str | None,
        Query(max_length=40, description="Runs created at or after this ISO date or date-time."),
    ] = None,
    until: Annotated[
        str | None,
        Query(
            max_length=40,
            description="Runs created before this ISO date-time; a date includes the whole day.",
        ),
    ] = None,
    version: Annotated[
        int | None, Query(ge=1, description="Only runs of this version number (needs agent_id).")
    ] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[RunOut]:
    """The signed-in user's runs, newest first."""
    stmt = select(Run).where(Run.owner_id == user.id).order_by(Run.created_at.desc())
    if agent_id:
        stmt = stmt.where(Run.project_id == agent_id)
    if status:
        stmt = stmt.where(Run.status == status)
    if active:
        stmt = stmt.where(Run.status.in_(OPEN_STATES))
    if kind:
        stmt = stmt.where(Run.kind == kind)
    if q and q.strip():
        pattern = _contains(q.strip())
        stmt = stmt.where(
            or_(Run.prompt.ilike(pattern, escape="\\"), Run.output.ilike(pattern, escape="\\"))
        )
    if since:
        stmt = stmt.where(Run.created_at >= _parse_when(since, name="since", end=False))
    if until:
        stmt = stmt.where(Run.created_at < _parse_when(until, name="until", end=True))
    if version is not None:
        if not agent_id:
            raise ApiError(422, "agent_required", "Filtering by version needs agent_id.")
        stmt = stmt.join(AgentVersion, AgentVersion.id == Run.version_id).where(
            AgentVersion.number == version
        )
    runs = list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())
    return await _serialize(session, runs)


@router.get("/runs/{run_id}", response_model=RunOut)
async def get_run(run_id: str, user: CurrentUser, session: Db) -> RunOut:
    return await _one(session, await _load_run(session, user, run_id))


async def _read_events(
    session: AsyncSession, run_id: str, after: int, limit: int
) -> list[EventOut]:
    rows = (
        (
            await session.execute(
                select(RunEvent)
                .where(RunEvent.run_id == run_id, RunEvent.seq > after)
                .order_by(RunEvent.seq)
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )
    return [EventOut(seq=e.seq, type=e.kind, at=e.created_at, data=e.payload) for e in rows]


@router.get("/runs/{run_id}/events", response_model=EventsOut)
async def list_events(
    run_id: str,
    user: CurrentUser,
    session: Db,
    after: Annotated[
        int, Query(ge=0, description="Return events with a higher sequence number.")
    ] = 0,
    limit: Annotated[int, Query(ge=1, le=1000)] = 500,
) -> EventsOut:
    run = await _load_run(session, user, run_id)
    events = await _read_events(session, run.id, after, limit)
    done = run.status in TERMINAL_STATES and len(events) < limit
    return EventsOut(events=events, status=run.status, done=done)  # type: ignore[arg-type]


def _sse(event: str, data: dict[str, Any], event_id: int | None = None) -> str:
    head = f"id: {event_id}\n" if event_id is not None else ""
    return f"{head}event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.get(
    "/runs/{run_id}/events/stream",
    response_class=StreamingResponse,
    responses={200: {"content": {"text/event-stream": {}}, "description": "Server-sent events."}},
)
async def stream_events(
    run_id: str,
    user: CurrentUser,
    session: Db,
    after: Annotated[int, Query(ge=0)] = 0,
) -> StreamingResponse:
    """Follow a run live (server-sent events).

    Each message is ``event: <type>`` with ``id: <seq>``. The stream ends with
    ``event: end`` once the run has finished and every event was delivered.
    """
    run = await _load_run(session, user, run_id)
    target = run.id

    async def generate() -> AsyncIterator[str]:
        cursor = after
        idle = 0.0
        while True:
            # Status first: the last events and the terminal status are committed together,
            # so a run seen as finished here has all its events visible to the next read.
            # Reading them the other way round can end the stream without the result.
            async with get_sessionmaker()() as db:
                status = (
                    await db.execute(select(Run.status).where(Run.id == target))
                ).scalar_one_or_none()
                events = await _read_events(db, target, cursor, 500)
            for event in events:
                cursor = event.seq
                yield _sse(event.type, {"seq": event.seq, "at": event.at, **event.data}, event.seq)
            if status is None:
                yield _sse("end", {"status": "deleted"})
                return
            if status in TERMINAL_STATES and len(events) < 500:
                yield _sse("end", {"status": status})
                return
            if events:
                idle = 0.0
            else:
                idle += 0.25
                if idle >= 15:  # keep proxies from closing an idle connection
                    idle = 0.0
                    yield ": keep-alive\n\n"
                await asyncio.sleep(0.25)

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


# ── control ──────────────────────────────────────────────────────────


@router.post("/runs/{run_id}/cancel", response_model=RunOut)
async def cancel_run(run_id: str, user: CurrentUser, session: Db) -> RunOut:
    """Stop a run. Has no effect on a run that already finished."""
    run = await _load_run(session, user, run_id)
    run = await execution.request_cancel(session, run)
    await session.commit()
    execution.nudge()
    return await _one(session, run)


@router.post("/runs/{run_id}/retry", response_model=RunOut, status_code=202)
async def retry_run(run_id: str, user: CurrentUser, session: Db) -> RunOut:
    """Run the same input again on the agent's current version, as a new run.

    A dry run is retried as a dry run.
    """
    run = await _load_run(session, user, run_id)
    if run.status not in TERMINAL_STATES:
        raise ApiError(409, "run_still_active", "This run has not finished yet.")
    return await queue_run(
        session,
        user,
        run.project_id,
        run.prompt or "",
        kind=run.kind if run.kind in ("run", "chat", "test") else "run",
        conversation_id=run.conversation_id,
        retry_of=run.id,
        dry_run=bool(run.dry_run),
    )


@router.post("/runs/{run_id}/approvals/{approval_id}", response_model=RunOut)
async def decide_approval(
    run_id: str, approval_id: str, body: ApprovalIn, user: CurrentUser, session: Db
) -> RunOut:
    """Approve or decline a sensitive action the agent is waiting on."""
    run = await _load_run(session, user, run_id)
    row = (
        await session.execute(
            select(RunApproval).where(
                RunApproval.run_id == run.id, RunApproval.request_id == approval_id
            )
        )
    ).scalar_one_or_none()
    if row is None:
        raise ApiError(404, "approval_not_found", "That approval request does not exist.")
    if row.status != "pending":
        raise ApiError(409, "approval_already_decided", f"This request was already {row.status}.")
    row.status = "approved" if body.approved else "declined"
    row.reason = (body.reason or "").strip()[:500] or None
    row.decided_by = user.id
    row.decided_at = utcnow()
    await session.commit()
    execution.nudge()
    return await _one(session, run)
