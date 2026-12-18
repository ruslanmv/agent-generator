"""Test Lab: saved test cases for an agent, real runs of them, and their evaluation.

A case belongs to one user and one agent; another user's case answers 404. Running a case
queues an ordinary run (``kind="test"``) through the same queue, limits and runtime as any
other run. Evaluation reads that run's stored result and events — never a model's opinion.
"""

from __future__ import annotations

import asyncio
import json
from typing import Annotated, Any, Literal

from agent_generator.starter_templates import get_template
from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.runs import RunOptions, RunOut, RunStatus, queue_run
from app.db.base import iso, utcnow
from app.db.models.platform import AgentVersion
from app.db.models.project import Project
from app.db.models.run import TERMINAL_STATES, Run, RunEvent
from app.db.models.test_case import TestCase
from app.db.models.user import User
from app.db.session import get_session
from app.errors import ApiError
from app.security.deps import get_current_user
from app.services import agents as agent_service
from app.services import regex_probe, test_lab
from app.settings import get_settings

router = APIRouter(prefix="/api/v1/agents/{agent_id}/test-cases", tags=["test-lab"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_session)]

MAX_CASES_PER_AGENT = 200
MAX_NOTES_CHARS = 2000
MAX_EVENTS_EVALUATED = 5000


class TestCaseIn(BaseModel):
    __test__ = False  # not a pytest test class

    name: str = Field(min_length=1, max_length=120)
    input: str = Field(min_length=1, description="What the agent is asked in this case.")
    assertions: list[test_lab.Assertion] = Field(min_length=1, max_length=test_lab.MAX_ASSERTIONS)
    notes: str | None = Field(default=None, max_length=MAX_NOTES_CHARS)
    source: Literal["manual", "suggested"] = "manual"


class TestCasePatch(BaseModel):
    __test__ = False  # not a pytest test class

    name: str | None = Field(default=None, min_length=1, max_length=120)
    input: str | None = Field(default=None, min_length=1)
    assertions: list[test_lab.Assertion] | None = Field(
        default=None, min_length=1, max_length=test_lab.MAX_ASSERTIONS
    )
    notes: str | None = Field(default=None, max_length=MAX_NOTES_CHARS)


class AssertionResultOut(BaseModel):
    index: int
    type: str
    label: str
    passed: bool
    measured: str | None
    evidence: str


class EvaluationOut(BaseModel):
    case_id: str
    run_id: str
    run_status: RunStatus
    #: Version number the run executed.
    version: int | None
    dry_run: bool
    passed: bool
    passed_count: int
    failed_count: int
    evaluated_at: str
    results: list[AssertionResultOut]


class TestCaseOut(BaseModel):
    __test__ = False  # not a pytest test class

    id: str
    agent_id: str
    name: str
    input: str
    assertions: list[test_lab.Assertion]
    notes: str | None
    source: str
    last_run_id: str | None
    #: Evaluation of ``last_run_id``, once it finished and was evaluated.
    last_result: EvaluationOut | None
    created_at: str
    updated_at: str


class SuggestionOut(BaseModel):
    key: str
    name: str
    #: ``None`` when the specification gives no input: the person writes one before saving.
    input: str | None
    assertions: list[test_lab.Assertion]
    notes: str | None
    #: Where in the specification the suggestion comes from.
    origin: str
    #: A saved case already has this exact input.
    saved: bool


class EvaluateIn(BaseModel):
    run_id: str = Field(min_length=1, max_length=36)


# ── helpers ──────────────────────────────────────────────────────────


async def _load_case(session: AsyncSession, user: User, agent: Project, case_id: str) -> TestCase:
    case = await session.get(TestCase, case_id)
    if case is None or case.owner_id != user.id or case.agent_id != agent.id:
        raise ApiError(404, "test_case_not_found", "That test case does not exist.")
    return case


def _out(case: TestCase) -> TestCaseOut:
    return TestCaseOut(
        id=case.id,
        agent_id=case.agent_id,
        name=case.name,
        input=case.input,
        assertions=case.assertions,  # type: ignore[arg-type]  # validated on write
        notes=case.notes,
        source=case.source,
        last_run_id=case.last_run_id,
        last_result=EvaluationOut(**case.last_result) if case.last_result else None,
        created_at=iso(case.created_at) or "",
        updated_at=iso(case.updated_at) or "",
    )


def _dump(assertions: list[Any]) -> list[dict[str, Any]]:
    return [a.model_dump(mode="json") for a in assertions]


async def _current_spec(session: AsyncSession, agent: Project) -> dict[str, Any]:
    version = await agent_service.get_version(session, agent)
    spec: dict[str, Any] = json.loads(version.spec_json)
    return spec


async def _check_tools(session: AsyncSession, agent: Project, assertions: list[Any]) -> None:
    unknown = test_lab.unknown_tools(assertions, await _current_spec(session, agent))
    if unknown:
        raise ApiError(
            422,
            "unknown_tool",
            f"This agent has no tool named {', '.join(repr(t) for t in unknown)}.",
            details={"unknown": unknown},
        )


def _check_input(text: str) -> str:
    text = text.strip()
    limit = get_settings().max_input_chars
    if not text:
        raise ApiError(422, "input_required", "Give the test case an input.")
    if len(text) > limit:
        raise ApiError(413, "input_too_long", f"The input is longer than {limit} characters.")
    return text


# ── cases ────────────────────────────────────────────────────────────


@router.get("", response_model=list[TestCaseOut])
async def list_cases(agent_id: str, user: CurrentUser, session: Db) -> list[TestCaseOut]:
    """The agent's saved test cases, oldest first."""
    agent = await agent_service.get_agent(session, user, agent_id)
    rows = (
        (
            await session.execute(
                select(TestCase)
                .where(TestCase.agent_id == agent.id, TestCase.owner_id == user.id)
                .order_by(TestCase.created_at, TestCase.id)
            )
        )
        .scalars()
        .all()
    )
    return [_out(case) for case in rows]


@router.post("", response_model=TestCaseOut, status_code=201)
async def create_case(
    agent_id: str, body: TestCaseIn, user: CurrentUser, session: Db
) -> TestCaseOut:
    agent = await agent_service.get_agent(session, user, agent_id)
    count = (
        await session.execute(
            select(func.count()).select_from(TestCase).where(TestCase.agent_id == agent.id)
        )
    ).scalar_one()
    if count >= MAX_CASES_PER_AGENT:
        raise ApiError(
            409,
            "too_many_test_cases",
            f"An agent can have at most {MAX_CASES_PER_AGENT} test cases. Delete some first.",
        )
    await _check_tools(session, agent, body.assertions)
    case = TestCase(
        agent_id=agent.id,
        owner_id=user.id,
        name=body.name.strip() or "Untitled case",
        input=_check_input(body.input),
        assertions=_dump(body.assertions),
        notes=(body.notes or "").strip() or None,
        source=body.source,
    )
    session.add(case)
    await session.commit()
    await session.refresh(case)
    return _out(case)


@router.get("/suggestions", response_model=list[SuggestionOut])
async def suggestions(agent_id: str, user: CurrentUser, session: Db) -> list[SuggestionOut]:
    """Cases derived deterministically from the specification and its starter template.

    Nothing here is generated by a model, and nothing is saved until the person saves it.
    """
    agent = await agent_service.get_agent(session, user, agent_id)
    spec = await _current_spec(session, agent)
    template: dict[str, Any] | None = None
    if agent.template_id:
        try:
            template = get_template(agent.template_id)
        except KeyError:
            template = None  # a template that was retired: suggest from the spec only
    saved_inputs = set(
        (
            await session.execute(
                select(TestCase.input).where(
                    TestCase.agent_id == agent.id, TestCase.owner_id == user.id
                )
            )
        )
        .scalars()
        .all()
    )
    return [
        SuggestionOut(**item, saved=item["input"] in saved_inputs)
        for item in test_lab.suggest(spec, template)
    ]


@router.get("/{case_id}", response_model=TestCaseOut)
async def get_case(agent_id: str, case_id: str, user: CurrentUser, session: Db) -> TestCaseOut:
    agent = await agent_service.get_agent(session, user, agent_id)
    return _out(await _load_case(session, user, agent, case_id))


@router.patch("/{case_id}", response_model=TestCaseOut)
async def update_case(
    agent_id: str, case_id: str, body: TestCasePatch, user: CurrentUser, session: Db
) -> TestCaseOut:
    agent = await agent_service.get_agent(session, user, agent_id)
    case = await _load_case(session, user, agent, case_id)
    fields = body.model_fields_set
    if "name" in fields and body.name is not None:
        case.name = body.name.strip() or case.name
    if "input" in fields and body.input is not None:
        case.input = _check_input(body.input)
    if "assertions" in fields and body.assertions is not None:
        await _check_tools(session, agent, body.assertions)
        case.assertions = _dump(body.assertions)
    if "notes" in fields:
        case.notes = (body.notes or "").strip() or None
    if fields & {"input", "assertions"}:
        # The stored verdict described the old definition.
        case.last_result = None
    case.updated_at = utcnow()
    await session.commit()
    await session.refresh(case)
    return _out(case)


@router.delete("/{case_id}", status_code=204, response_class=Response)
async def delete_case(agent_id: str, case_id: str, user: CurrentUser, session: Db) -> Response:
    agent = await agent_service.get_agent(session, user, agent_id)
    case = await _load_case(session, user, agent, case_id)
    await session.delete(case)
    await session.commit()
    return Response(status_code=204)


# ── run and evaluate ─────────────────────────────────────────────────


@router.post("/{case_id}/runs", response_model=RunOut, status_code=202)
async def run_case(
    agent_id: str, case_id: str, body: RunOptions, user: CurrentUser, session: Db
) -> RunOut:
    """Queue a real run of the case's input (a fresh run: no conversation memory)."""
    agent = await agent_service.get_agent(session, user, agent_id)
    case = await _load_case(session, user, agent, case_id)

    def link(run: Run) -> None:
        case.last_run_id = run.id
        case.last_result = None

    return await queue_run(
        session,
        user,
        agent.id,
        case.input,
        kind="test",
        expected_version=body.expected_version,
        version=body.version,
        dry_run=body.dry_run,
        link=link,
    )


async def _snapshot(session: AsyncSession, run: Run) -> test_lab.RunSnapshot:
    events = await session.scalars(
        select(RunEvent)
        .where(RunEvent.run_id == run.id)
        .order_by(RunEvent.seq)
        .limit(MAX_EVENTS_EVALUATED)
    )
    duration = None
    if run.started_at and run.finished_at:
        duration = int((run.finished_at - run.started_at).total_seconds() * 1000)
    result = run.result or {}
    return test_lab.RunSnapshot(
        status=run.status,
        output=run.output,
        duration_ms=duration,
        usage=run.usage,
        citations=list(result.get("citations") or []),
        events=[(event.kind, event.payload or {}) for event in events],
    )


@router.post("/{case_id}/evaluate", response_model=EvaluationOut)
async def evaluate_case(
    agent_id: str, case_id: str, body: EvaluateIn, user: CurrentUser, session: Db
) -> EvaluationOut:
    """Check the case's assertions against a finished run of this agent.

    The verdict is stored on the case when the run is the case's latest run.
    """
    agent = await agent_service.get_agent(session, user, agent_id)
    case = await _load_case(session, user, agent, case_id)
    run = await session.get(Run, body.run_id)
    if run is None or run.owner_id != user.id or run.project_id != agent.id:
        raise ApiError(404, "run_not_found", "That run does not exist.")
    if run.status not in TERMINAL_STATES:
        raise ApiError(409, "run_still_active", "This run has not finished yet.")
    snapshot = await _snapshot(session, run)
    version = None
    if run.version_id:
        version = (
            await session.execute(
                select(AgentVersion.number).where(AgentVersion.id == run.version_id)
            )
        ).scalar_one_or_none()
    assertions = test_lab.ASSERTIONS.validate_python(case.assertions)
    # Regular expressions run in a child process with a deadline; keep the loop free.
    verdicts = await asyncio.to_thread(test_lab.evaluate, assertions, snapshot, regex_probe.search)
    passed = sum(1 for v in verdicts if v.passed)
    evaluation = EvaluationOut(
        case_id=case.id,
        run_id=run.id,
        run_status=run.status,  # type: ignore[arg-type]
        version=version,
        dry_run=bool(run.dry_run),
        passed=passed == len(verdicts),
        passed_count=passed,
        failed_count=len(verdicts) - passed,
        evaluated_at=iso(utcnow()) or "",
        results=[AssertionResultOut(**v.as_dict()) for v in verdicts],
    )
    if case.last_run_id == run.id:
        case.last_result = evaluation.model_dump(mode="json")
        await session.commit()
    return evaluation
