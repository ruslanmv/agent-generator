"""Liveness, readiness and metrics.

- ``/livez``   — the process is up.
- ``/readyz``  — the database answers and (when embedded) the run supervisor is alive.
- ``/healthz`` — same as ``/readyz`` (default probe path).
- ``/metrics`` — Prometheus text format.
"""

from __future__ import annotations

import hmac
from typing import Annotated

import structlog
from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse, PlainTextResponse
from pydantic import BaseModel
from sqlalchemy import func, select, text

from app import __version__
from app.db.models.project import Project
from app.db.models.run import Run
from app.db.models.user import User
from app.db.session import get_sessionmaker
from app.errors import ApiError
from app.middleware.audit import REQUEST_COUNTS
from app.services import execution
from app.settings import Settings, get_settings

router = APIRouter(tags=["health"])
log = structlog.get_logger("health")


class HealthResponse(BaseModel):
    status: str
    service: str
    version: str
    env: str


class ReadyResponse(HealthResponse):
    checks: dict[str, str]


def _base(settings: Settings, status: str) -> dict[str, str]:
    return {
        "status": status,
        "service": settings.service_name,
        "version": __version__,
        "env": settings.env,
    }


@router.get("/livez", response_model=HealthResponse)
def livez(settings: Annotated[Settings, Depends(get_settings)]) -> HealthResponse:
    return HealthResponse(**_base(settings, "ok"))


async def _readiness(settings: Settings) -> tuple[bool, dict[str, str]]:
    checks: dict[str, str] = {}
    try:
        async with get_sessionmaker()() as session:
            await session.execute(text("SELECT 1"))
        checks["database"] = "ok"
    except Exception as exc:
        log.error("readyz.database_failed", error=type(exc).__name__)
        checks["database"] = "unreachable"
    if settings.worker_mode == "embedded":
        supervisor = execution.get_supervisor()
        checks["worker"] = "ok" if supervisor is not None and supervisor.running else "stopped"
    else:
        checks["worker"] = settings.worker_mode
    ready = checks["database"] == "ok" and checks["worker"] != "stopped"
    return ready, checks


@router.get("/readyz", response_model=ReadyResponse, responses={503: {"model": ReadyResponse}})
@router.get("/healthz", response_model=ReadyResponse, responses={503: {"model": ReadyResponse}})
async def readyz(settings: Annotated[Settings, Depends(get_settings)]) -> JSONResponse:
    ready, checks = await _readiness(settings)
    body = {**_base(settings, "ready" if ready else "not_ready"), "checks": checks}
    return JSONResponse(body, status_code=200 if ready else 503)


def _escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"')


@router.get("/metrics", response_class=PlainTextResponse, include_in_schema=False)
async def metrics(
    request: Request, settings: Annotated[Settings, Depends(get_settings)]
) -> Response:
    if settings.metrics_token:
        header = request.headers.get("authorization", "")
        supplied = header.split(" ", 1)[1].strip() if header.lower().startswith("bearer ") else ""
        if not hmac.compare_digest(supplied, settings.metrics_token):
            raise ApiError(401, "authentication_required", "A metrics token is required.")
    elif settings.env == "prod":
        raise ApiError(
            404, "not_found", "Not found."
        )  # never expose metrics unauthenticated in prod

    async with get_sessionmaker()() as session:
        by_status = (
            await session.execute(select(Run.status, func.count()).group_by(Run.status))
        ).all()
        agents = (await session.execute(select(func.count()).select_from(Project))).scalar_one()
        users = (await session.execute(select(func.count()).select_from(User))).scalar_one()
    supervisor = execution.get_supervisor()
    lines = [
        "# HELP ag_build_info Build information.",
        "# TYPE ag_build_info gauge",
        f'ag_build_info{{version="{_escape(__version__)}"}} 1',
        "# HELP ag_runs Runs by current status.",
        "# TYPE ag_runs gauge",
    ]
    counts = {str(status): int(n) for status, n in by_status}
    for status in (
        "queued",
        "preparing",
        "running",
        "waiting_for_approval",
        "succeeded",
        "failed",
        "cancelled",
        "timed_out",
    ):
        lines.append(f'ag_runs{{status="{status}"}} {counts.get(status, 0)}')
    lines += [
        "# HELP ag_queue_depth Runs waiting for a worker.",
        "# TYPE ag_queue_depth gauge",
        f"ag_queue_depth {counts.get('queued', 0) + counts.get('pending', 0)}",
        "# HELP ag_worker_active_runs Runs executing in this process.",
        "# TYPE ag_worker_active_runs gauge",
        f"ag_worker_active_runs {supervisor.active_runs if supervisor else 0}",
        "# HELP ag_agents Agents stored.",
        "# TYPE ag_agents gauge",
        f"ag_agents {int(agents)}",
        "# HELP ag_users Accounts.",
        "# TYPE ag_users gauge",
        f"ag_users {int(users)}",
        "# HELP ag_http_requests_total HTTP requests handled by this process.",
        "# TYPE ag_http_requests_total counter",
    ]
    for (method, status_class), n in sorted(REQUEST_COUNTS.items()):
        lines.append(
            f'ag_http_requests_total{{method="{_escape(method)}",status="{status_class}"}} {n}'
        )
    return PlainTextResponse("\n".join(lines) + "\n", media_type="text/plain; version=0.0.4")
