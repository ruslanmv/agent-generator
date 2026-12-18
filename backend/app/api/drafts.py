"""Draft review and approval — the human half of the MCP consent flow.

An assistant connected over MCP can *plan* a draft (``agent_plan``) but cannot create
an agent from it until a signed-in person opens the draft in Studio, reviews the exact
specification, and approves its hash here. The approval reference returned by
``POST /api/v1/drafts/{id}/approve`` is single use, expires, and only works for the
same account, draft, hash and operation. There is no MCP tool that approves.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import iso
from app.db.models.user import User
from app.db.session import get_session
from app.security.deps import get_current_user
from app.services import drafts

router = APIRouter(prefix="/api/v1/drafts", tags=["drafts"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_session)]


class DraftToolOut(BaseModel):
    id: str
    template: str
    #: False when the template is not in this server's tool catalogue.
    known: bool
    title: str
    network: bool
    writes: bool
    requires_approval: bool
    #: Names of the credentials the tool needs (never values).
    credentials: list[str]


class DraftPermissionsOut(BaseModel):
    network: bool
    external_write: bool
    require_approval: list[str]
    knowledge: bool


class DraftConnectionOut(BaseModel):
    id: str
    name: str
    kind: str


class DraftAgentOut(BaseModel):
    id: str
    role: str
    goal: str
    tools: list[str]


class DraftTaskOut(BaseModel):
    id: str
    description: str
    agent_id: str
    expected_output: str
    depends_on: list[str]


class DraftLimitsOut(BaseModel):
    max_steps: int | None = None
    max_tool_calls: int | None = None
    timeout_seconds: int | None = None


class DraftOut(BaseModel):
    id: str
    state: Literal["awaiting_review", "approved", "consumed"]
    expired: bool
    #: ``sha256:<hex>`` of the canonical specification. Approve exactly this value.
    spec_hash: str
    name: str
    description: str
    framework: str
    instructions: str
    agents: list[DraftAgentOut]
    tasks: list[DraftTaskOut]
    limits: DraftLimitsOut
    #: The full specification, with credential-looking values redacted.
    spec: dict[str, Any]
    redacted_fields: list[str]
    planner: str
    planner_detail: str
    #: Where the draft came from (``mcp``).
    source: str
    model: str | None
    connection: DraftConnectionOut | None
    template_id: str | None
    warnings: list[str]
    errors: list[str]
    runnable: bool
    permissions: DraftPermissionsOut
    tools: list[DraftToolOut]
    created_at: str
    expires_at: str
    approved_at: str | None
    #: The agent created from this draft, once it has been.
    agent_id: str | None


class DraftApproveIn(BaseModel):
    spec_hash: str = Field(
        min_length=10, max_length=80, description="The exact hash shown on the review page."
    )


class DraftApprovalOut(BaseModel):
    #: Opaque, single-use reference. Shown once; give it to the assistant that asked.
    approval_ref: str
    draft_id: str
    spec_hash: str
    operation: Literal["agent_create"]
    expires_at: str


def _text(value: Any) -> str:  # noqa: ANN401 — redacted JSON value
    return value if isinstance(value, str) else ("" if value is None else str(value))


def _draft_out(view: dict[str, Any]) -> DraftOut:
    spec = view["spec"]
    limits = spec.get("limits") or {}
    return DraftOut(
        id=view["id"],
        state=view["state"],
        expired=view["expired"],
        spec_hash=view["spec_hash"],
        name=_text(spec.get("name")),
        description=_text(spec.get("description")),
        framework=_text(spec.get("framework")),
        instructions=_text(spec.get("instructions")),
        agents=[
            DraftAgentOut(
                id=_text(a.get("id")),
                role=_text(a.get("role")),
                goal=_text(a.get("goal")),
                tools=[_text(t) for t in a.get("tools") or []],
            )
            for a in spec.get("agents") or []
        ],
        tasks=[
            DraftTaskOut(
                id=_text(t.get("id")),
                description=_text(t.get("description")),
                agent_id=_text(t.get("agent_id")),
                expected_output=_text(t.get("expected_output")),
                depends_on=[_text(d) for d in t.get("depends_on") or []],
            )
            for t in spec.get("tasks") or []
        ],
        limits=DraftLimitsOut(
            **{
                k: v
                for k, v in limits.items()
                if k in DraftLimitsOut.model_fields and isinstance(v, int)
            }
        ),
        spec=spec,
        redacted_fields=view["redacted_fields"],
        planner=view["planner"],
        planner_detail=view["planner_detail"],
        source=view["source"],
        model=view["model"],
        connection=DraftConnectionOut(**view["connection"]) if view["connection"] else None,
        template_id=view["template_id"],
        warnings=view["warnings"],
        errors=view["errors"],
        runnable=view["runnable"],
        permissions=DraftPermissionsOut(**view["permissions"]),
        tools=[DraftToolOut(**tool) for tool in view["tools"]],
        created_at=view["created_at"],
        expires_at=view["expires_at"],
        approved_at=view["approved_at"],
        agent_id=view["agent_id"],
    )


@router.get("/{draft_id}", response_model=DraftOut)
async def get_draft(draft_id: str, user: CurrentUser, session: Db) -> DraftOut:
    """The exact draft to review: tasks, tools and their permissions, model, warnings, hash."""
    draft = await drafts.get_draft(session, user, draft_id)
    return _draft_out(await drafts.review(session, user, draft))


@router.post("/{draft_id}/approve", response_model=DraftApprovalOut)
async def approve_draft(
    draft_id: str, body: DraftApproveIn, user: CurrentUser, session: Db
) -> DraftApprovalOut:
    """Approve the reviewed hash. Returns a single-use reference that expires.

    Fails when the hash differs from the stored draft, the draft expired, an agent was
    already created from it, or it has problems that would prevent creation.
    """
    reference, approval = await drafts.approve_draft(session, user, draft_id, body.spec_hash)
    # Make the reference valid before it is shown.
    await session.commit()
    return DraftApprovalOut(
        approval_ref=reference,
        draft_id=approval.draft_id,
        spec_hash=approval.spec_hash,
        operation="agent_create",
        expires_at=iso(approval.expires_at) or "",
    )
