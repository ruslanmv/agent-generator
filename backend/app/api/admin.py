"""Operator views: service overview and audit log (admin only)."""

from __future__ import annotations

from datetime import timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import iso, utcnow
from app.db.models.audit import AuditEvent
from app.db.models.platform import ProductEvent
from app.db.models.project import Project
from app.db.models.run import Run
from app.db.models.user import User
from app.db.session import get_session
from app.errors import ApiError
from app.security.deps import require_admin
from app.services import execution
from app.settings import Settings, get_settings

router = APIRouter(prefix="/api/v1/admin", tags=["admin"])

Admin = Annotated[User, Depends(require_admin)]
Db = Annotated[AsyncSession, Depends(get_session)]


class WorkerOut(BaseModel):
    mode: str
    running: bool
    active_runs: int
    worker_id: str | None


class OverviewOut(BaseModel):
    users: int
    agents: int
    runs_total: int
    runs_24h: dict[str, int]
    queue_depth: int
    #: Counts of product events over the last 7 days (names only, no content).
    events_7d: dict[str, int]
    worker: WorkerOut


class AuditOut(BaseModel):
    id: str
    actor_id: str | None
    actor_username: str | None
    method: str
    path: str
    status_code: int
    request_id: str | None
    ip: str | None
    created_at: str


@router.get("/overview", response_model=OverviewOut)
async def overview(
    _: Admin, session: Db, settings: Annotated[Settings, Depends(get_settings)]
) -> OverviewOut:
    now = utcnow()

    async def count(model: type) -> int:
        return int((await session.execute(select(func.count()).select_from(model))).scalar_one())

    runs_24h = dict(
        (
            await session.execute(
                select(Run.status, func.count())
                .where(Run.created_at >= now - timedelta(days=1))
                .group_by(Run.status)
            )
        ).all()
    )
    events = dict(
        (
            await session.execute(
                select(ProductEvent.name, func.count())
                .where(ProductEvent.created_at >= now - timedelta(days=7))
                .group_by(ProductEvent.name)
            )
        ).all()
    )
    queue = (
        await session.execute(
            select(func.count()).select_from(Run).where(Run.status.in_(("queued", "pending")))
        )
    ).scalar_one()
    supervisor = execution.get_supervisor()
    return OverviewOut(
        users=await count(User),
        agents=await count(Project),
        runs_total=await count(Run),
        runs_24h={str(k): int(v) for k, v in runs_24h.items()},
        queue_depth=int(queue),
        events_7d={str(k): int(v) for k, v in events.items()},
        worker=WorkerOut(
            mode=settings.worker_mode,
            running=bool(supervisor and supervisor.running),
            active_runs=supervisor.active_runs if supervisor else 0,
            worker_id=supervisor.worker_id if supervisor else None,
        ),
    )


@router.get("/audit", response_model=list[AuditOut])
async def list_audit_events(
    _: Admin,
    session: Db,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    method: Annotated[str | None, Query()] = None,
    path: Annotated[str | None, Query(description="Substring match on path.")] = None,
    actor: Annotated[
        str | None, Query(max_length=128, description="Exact account name or id.")
    ] = None,
    status: Annotated[
        Literal["2xx", "3xx", "4xx", "5xx"] | None, Query(description="Status code class.")
    ] = None,
    after_id: Annotated[
        str | None,
        Query(max_length=36, description="Paging: records listed after this record id."),
    ] = None,
) -> list[AuditOut]:
    stmt = (
        select(AuditEvent).order_by(AuditEvent.created_at.desc(), AuditEvent.id.desc()).limit(limit)
    )
    if method:
        stmt = stmt.where(AuditEvent.method == method.upper())
    if path:
        stmt = stmt.where(AuditEvent.path.contains(path))
    if actor:
        stmt = stmt.where((AuditEvent.actor_username == actor) | (AuditEvent.actor_id == actor))
    if status:
        low = int(status[0]) * 100
        stmt = stmt.where(AuditEvent.status_code >= low, AuditEvent.status_code < low + 100)
    if after_id:
        anchor = await session.get(AuditEvent, after_id)
        if anchor is None:
            raise ApiError(404, "audit_event_not_found", "That audit record does not exist.")
        stmt = stmt.where(
            (AuditEvent.created_at < anchor.created_at)
            | ((AuditEvent.created_at == anchor.created_at) & (AuditEvent.id < anchor.id))
        )
    rows = (await session.execute(stmt)).scalars().all()
    return [
        AuditOut(
            id=e.id,
            actor_id=e.actor_id,
            actor_username=e.actor_username,
            method=e.method,
            path=e.path,
            status_code=e.status_code,
            request_id=e.request_id,
            ip=e.ip,
            created_at=iso(e.created_at) or "",
        )
        for e in rows
    ]
