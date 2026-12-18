"""Call a published agent with its own API key.

This is the hosted publishing target: ``POST /api/v1/agents/{id}/publish`` returns an
endpoint and a key; holders of that key can run the agent — and nothing else. Calls run the
version pinned at publish time (agents published before pinning existed follow the
current version).
"""

from __future__ import annotations

import hmac
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.agents import hash_publish_key
from app.api.runs import CitationOut, RunError, RunStatus, UsageOut
from app.db.models.platform import AgentVersion
from app.db.models.project import Project
from app.db.models.run import Run
from app.db.models.user import User
from app.db.session import get_session
from app.errors import ApiError
from app.security.ratelimit import limiter
from app.services import agents as agent_service
from app.services import execution
from app.settings import get_settings

router = APIRouter(prefix="/api/v1/published", tags=["published"])

Db = Annotated[AsyncSession, Depends(get_session)]


class InvokeIn(BaseModel):
    input: str = Field(min_length=1)


class PublishedRunOut(BaseModel):
    id: str
    status: RunStatus
    output: str | None
    error: RunError | None
    citations: list[CitationOut]
    usage: UsageOut | None
    #: True while a sensitive action waits for the agent owner's approval.
    waiting_for_approval: bool


async def _authorize(request: Request, session: AsyncSession, agent_id: str) -> Project:
    header = request.headers.get("authorization", "")
    key = header.split(" ", 1)[1].strip() if header.lower().startswith("bearer ") else ""
    agent = await session.get(Project, agent_id)
    expected = agent.publish_key_hash if agent else None
    # Compare even when the agent is missing, so timing does not reveal which ids exist.
    supplied = hash_publish_key(key)
    if (
        not hmac.compare_digest(supplied, expected or hash_publish_key("unpublished"))
        or expected is None
    ):
        raise ApiError(
            401, "invalid_api_key", "The API key is missing or not valid for this agent."
        )
    assert agent is not None
    return agent


async def _version_to_run(session: AsyncSession, agent: Project) -> AgentVersion:
    """The pinned version; the current one only for rows published before pinning."""
    if agent.published_version_id is None:
        return await agent_service.get_version(session, agent)
    version = await session.get(AgentVersion, agent.published_version_id)
    if version is None or version.agent_id != agent.id:
        raise ApiError(
            409,
            "published_version_missing",
            "The version this endpoint was published with no longer exists. "
            "The owner must publish the agent again.",
        )
    return version


def _out(run: Run) -> PublishedRunOut:
    result = run.result or {}
    return PublishedRunOut(
        id=run.id,
        status=run.status,  # type: ignore[arg-type]
        output=run.output,
        error=(
            RunError(code=run.error_code or "run_failed", message=run.error or "The run failed.")
            if run.status in ("failed", "timed_out", "cancelled")
            else None
        ),
        citations=[
            CitationOut(
                n=int(c.get("n") or 0),
                kind=c.get("kind"),
                title=c.get("title"),
                ref=c.get("ref"),
                locator=c.get("locator"),
                cited=c.get("cited"),
            )
            for c in result.get("citations") or []
        ],
        usage=UsageOut(**run.usage) if run.usage else None,
        waiting_for_approval=run.status == "waiting_for_approval",
    )


@router.post("/{agent_id}/runs", response_model=PublishedRunOut, status_code=202)
async def invoke(agent_id: str, body: InvokeIn, request: Request, session: Db) -> PublishedRunOut:
    """Start a run. Poll ``GET …/runs/{id}`` until the status is final."""
    agent = await _authorize(request, session, agent_id)
    limiter.check(f"published:{agent.id}", get_settings().rate_limit_runs_per_minute)
    owner = await session.get(User, agent.owner_id)
    if owner is None or owner.disabled:
        raise ApiError(
            401, "invalid_api_key", "The API key is missing or not valid for this agent."
        )
    version = await _version_to_run(session, agent)
    run = await execution.enqueue_run(session, owner, agent, version, text=body.input, kind="api")
    await session.commit()
    execution.nudge()
    return _out(run)


@router.get("/{agent_id}/runs/{run_id}", response_model=PublishedRunOut)
async def get_published_run(
    agent_id: str, run_id: str, request: Request, session: Db
) -> PublishedRunOut:
    agent = await _authorize(request, session, agent_id)
    run = await session.get(Run, run_id)
    # Only runs started with the key are visible through it.
    if run is None or run.project_id != agent.id or run.kind != "api":
        raise ApiError(404, "run_not_found", "That run does not exist.")
    return _out(run)
