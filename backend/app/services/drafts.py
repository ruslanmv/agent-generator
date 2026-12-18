"""Drafts and human consent for confirmed writes (v0.3.0 MCP milestone M1).

Lifecycle::

    plan  ──► draft (awaiting_review, expires in 30 min)
               │  Studio: GET /api/v1/drafts/{id}, a signed-in person reviews it
               ▼
    POST /api/v1/drafts/{id}/approve {spec_hash}  ──► approval reference (single use)
               │  the person gives the reference to their assistant
               ▼
    agent_create(draft_id, approved_hash, approval_ref, idempotency_key)
               └─► one transaction: consume approval + create agent/version
                   + record idempotency key + mark draft consumed

An approval is created only by :func:`approve_draft`, which is reached only through
an authenticated Studio REST request. Nothing a model writes into a tool call can
create one. The approval is bound to the owner, the draft, the exact specification
hash and the operation; it expires and can be used once.

The draft hash, the stored version hash and the export header hash are all
:func:`agent_generator.application.runtime_project.spec_hash` of the same
specification.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import secrets
from datetime import datetime, timedelta
from typing import Any

import structlog
from agent_generator.agent_runtime.tools import TOOL_CATALOG
from agent_generator.application.runtime_planning import PlanOutcome
from agent_generator.application.runtime_project import (
    check_runnable,
    spec_canonical_json,
    spec_hash,
)
from agent_generator.domain.project_spec import ProjectSpec
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.base import iso, utcnow
from app.db.models.consent import (
    DRAFT_APPROVED,
    DRAFT_AWAITING_REVIEW,
    DRAFT_CONSUMED,
    AgentDraft,
    DraftApproval,
)
from app.db.models.platform import ProviderConnection
from app.db.models.user import User
from app.db.session import affected_rows
from app.errors import ApiError
from app.services import agents as agent_service
from app.services import analytics, idempotency, model_gateway
from app.settings import get_settings

log = structlog.get_logger("drafts")

#: Version of the consent rules an approval was given under.
POLICY_VERSION = "consent-v1"
#: The only operation an approval can authorise in this release.
OPERATION_CREATE = "agent_create"
#: Unexpired drafts one person may keep at a time.
MAX_OPEN_DRAFTS = 50
#: Attempts for a create that lost a race with a concurrent duplicate.
_MAX_ATTEMPTS = 5

#: Key names (split on ``_``/``-``/case) that look like credentials. Whole segments
#: only, so ``max_tokens`` is not mistaken for a token.
_SENSITIVE_KEY = re.compile(
    r"(^|_)(api_?key|apikey|secret|client_secret|token|access_token|refresh_token|password"
    r"|passwd|authorization|bearer|credential|credentials|private_key)($|_)"
)
REDACTED = "[redacted]"


# ── identifiers ──────────────────────────────────────────────────────


def new_draft_id() -> str:
    return "drf_" + secrets.token_urlsafe(18)


def new_approval_ref() -> str:
    return "apr_" + secrets.token_urlsafe(24)


def ref_hash(approval_ref: str) -> str:
    return hashlib.sha256(approval_ref.encode("utf-8")).hexdigest()


# ── presentation helpers (shared by Studio REST and MCP) ─────────────


def _is_sensitive(key: str) -> bool:
    normalized = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", key).replace("-", "_").lower()
    return _SENSITIVE_KEY.search(normalized) is not None


def redact_spec(data: Any, path: str = "") -> tuple[Any, list[str]]:  # noqa: ANN401 — JSON
    """Replace values under credential-looking keys. Specifications should never hold
    secrets (credentials live in the secrets backend); this is defence in depth."""
    redacted: list[str] = []
    if isinstance(data, dict):
        out: dict[str, Any] = {}
        for key, value in data.items():
            where = f"{path}.{key}" if path else str(key)
            if _is_sensitive(str(key)) and isinstance(value, str):
                out[key] = REDACTED
                redacted.append(where)
            else:
                out[key], inner = redact_spec(value, where)
                redacted.extend(inner)
        return out, redacted
    if isinstance(data, list):
        items = []
        for index, value in enumerate(data):
            item, inner = redact_spec(value, f"{path}[{index}]")
            items.append(item)
            redacted.extend(inner)
        return items, redacted
    return data, redacted


def tool_grants(spec: dict[str, Any]) -> list[dict[str, Any]]:
    """Each tool the specification grants, with the catalogue's permission flags."""
    require = set((spec.get("permissions") or {}).get("require_approval") or [])
    grants = []
    for entry in spec.get("tools") or []:
        tool_id, template = str(entry.get("id")), str(entry.get("template"))
        definition = TOOL_CATALOG.get(template)
        grants.append(
            {
                "id": tool_id,
                "template": template,
                "known": definition is not None,
                "title": definition.title if definition else template,
                "network": bool(definition and definition.network),
                "writes": bool(definition and definition.writes),
                "requires_approval": bool(
                    (definition and definition.requires_approval) or tool_id in require
                ),
                "credentials": list(definition.credentials) if definition else [],
            }
        )
    return grants


# ── reading ──────────────────────────────────────────────────────────


def is_expired(draft: AgentDraft, now: datetime | None = None) -> bool:
    return draft.expires_at <= (now or utcnow())


def draft_spec(draft: AgentDraft) -> ProjectSpec:
    return agent_service.parse_spec(json.loads(draft.spec_json))


async def get_draft(session: AsyncSession, user: User, draft_id: str) -> AgentDraft:
    draft = await session.get(AgentDraft, draft_id)
    # Same answer for "missing" and "not yours".
    if draft is None or draft.owner_id != user.id:
        raise ApiError(404, "draft_not_found", "That draft does not exist.")
    return draft


async def connection_ref(
    session: AsyncSession, user: User, connection_id: str | None
) -> dict[str, str] | None:
    if not connection_id:
        return None
    if connection_id == model_gateway.MANAGED_ID:
        managed = model_gateway.managed_connection(get_settings())
        return (
            None if managed is None else {"id": managed.id, "name": managed.name, "kind": "managed"}
        )
    row = await session.get(ProviderConnection, connection_id)
    if row is None or row.owner_id != user.id:
        return None
    return {"id": row.id, "name": row.name, "kind": row.kind}


async def latest_approval(session: AsyncSession, draft: AgentDraft) -> DraftApproval | None:
    stmt = (
        select(DraftApproval)
        .where(DraftApproval.draft_id == draft.id)
        .order_by(DraftApproval.created_at.desc())
        .limit(1)
    )
    return (await session.execute(stmt)).scalar_one_or_none()


async def review(session: AsyncSession, user: User, draft: AgentDraft) -> dict[str, Any]:
    """What a person must see before approving: the exact draft, redacted."""
    spec = json.loads(draft.spec_json)
    redacted, redacted_paths = redact_spec(spec)
    approval = await latest_approval(session, draft)
    now = utcnow()
    return {
        "id": draft.id,
        "state": draft.state,
        "expired": is_expired(draft, now),
        "spec_hash": draft.spec_hash,
        "spec": redacted,
        "redacted_fields": redacted_paths,
        "planner": draft.planner,
        "planner_detail": str(draft.provenance.get("detail") or ""),
        "source": str(draft.provenance.get("source") or "unknown"),
        "model": (spec.get("llm") or {}).get("model") or None,
        "connection": await connection_ref(session, user, draft.connection_id),
        "connection_id": draft.connection_id,
        "template_id": draft.template_id,
        "warnings": list(draft.validation.get("warnings") or []),
        "errors": list(draft.validation.get("errors") or []),
        "runnable": bool(draft.validation.get("runnable")),
        "permissions": {
            "network": bool((spec.get("permissions") or {}).get("network")),
            "external_write": bool((spec.get("permissions") or {}).get("external_write")),
            "require_approval": list((spec.get("permissions") or {}).get("require_approval") or []),
            "knowledge": bool((spec.get("knowledge") or {}).get("enabled")),
        },
        "tools": tool_grants(spec),
        "created_at": iso(draft.created_at),
        "expires_at": iso(draft.expires_at),
        "approved_at": iso(approval.created_at) if approval else None,
        "agent_id": draft.agent_id,
    }


# ── planning → draft ─────────────────────────────────────────────────


async def purge_expired(session: AsyncSession, owner_id: str | None = None) -> None:
    """Delete expired drafts (and their approvals). ``owner_id`` limits it to one person."""
    now = utcnow()
    expired = select(AgentDraft.id).where(AgentDraft.expires_at <= now)
    if owner_id is not None:
        expired = expired.where(AgentDraft.owner_id == owner_id)
    await session.execute(delete(DraftApproval).where(DraftApproval.draft_id.in_(expired)))
    stmt = delete(AgentDraft).where(AgentDraft.expires_at <= now)
    if owner_id is not None:
        stmt = stmt.where(AgentDraft.owner_id == owner_id)
    await session.execute(stmt)


async def cleanup(session: AsyncSession) -> None:
    """Remove expired drafts, approvals and idempotency records (periodic maintenance)."""
    await purge_expired(session)
    await session.execute(delete(DraftApproval).where(DraftApproval.expires_at <= utcnow()))
    await idempotency.purge_expired(session)


async def create_draft(
    session: AsyncSession,
    user: User,
    outcome: PlanOutcome,
    *,
    connection_id: str | None,
    template_id: str | None = None,
    source: str,
    client_id: str | None = None,
) -> AgentDraft:
    """Persist a planned specification for review. Validation is recorded, not hidden."""
    await purge_expired(session, user.id)
    open_drafts = (
        await session.execute(
            select(func.count()).select_from(AgentDraft).where(AgentDraft.owner_id == user.id)
        )
    ).scalar_one()
    if int(open_drafts) >= MAX_OPEN_DRAFTS:
        raise ApiError(
            409,
            "draft_limit_reached",
            f"You have {MAX_OPEN_DRAFTS} drafts waiting for review. Approve them or wait "
            "until they expire.",
        )
    await agent_service.check_connection(session, user, connection_id)
    spec = outcome.spec
    errors, warnings = check_runnable(spec)
    now = utcnow()
    draft = AgentDraft(
        id=new_draft_id(),
        owner_id=user.id,
        spec_json=spec_canonical_json(spec),
        spec_hash=spec_hash(spec),
        planner=outcome.planner,
        provenance={
            "planner": outcome.planner,
            "detail": outcome.detail[:1000],
            "model": spec.llm.model or None,
            "usage": outcome.usage,
            "source": source,
            "client_id": client_id,
        },
        connection_id=connection_id,
        template_id=template_id,
        validation={
            "errors": errors,
            "warnings": list(dict.fromkeys([*outcome.warnings, *warnings])),
            "runnable": not errors,
        },
        state=DRAFT_AWAITING_REVIEW,
        created_at=now,
        expires_at=now + timedelta(seconds=get_settings().draft_ttl_seconds),
    )
    session.add(draft)
    await session.flush()
    return draft


async def validate(session: AsyncSession, user: User, draft: AgentDraft) -> dict[str, Any]:
    """Re-check a draft now: integrity, runnability, model connection and expiry."""
    errors: list[str] = []
    warnings: list[str] = []
    spec = draft_spec(draft)
    current_hash = spec_hash(spec)
    if current_hash != draft.spec_hash:
        errors.append("The stored draft no longer matches its hash. Plan it again.")
    run_errors, run_warnings = check_runnable(spec)
    errors.extend(run_errors)
    warnings.extend(run_warnings)
    try:
        await agent_service.check_connection(session, user, draft.connection_id)
    except ApiError as exc:
        errors.append(exc.message)
    expired = is_expired(draft)
    if expired:
        errors.append("This draft has expired. Plan the agent again.")
    if draft.state == DRAFT_CONSUMED:
        errors.append("An agent was already created from this draft.")
    return {
        "draft_id": draft.id,
        "spec_hash": draft.spec_hash,
        "state": draft.state,
        "expired": expired,
        "expires_at": iso(draft.expires_at),
        "errors": errors,
        "warnings": warnings,
        "runnable": not run_errors,
        "creatable": not errors,
    }


# ── consent ──────────────────────────────────────────────────────────


async def approve_draft(
    session: AsyncSession, user: User, draft_id: str, approved_hash: str
) -> tuple[str, DraftApproval]:
    """Record a signed-in person's approval of the exact hash they reviewed.

    Call only from an authenticated Studio request. Returns the opaque reference
    (shown once) and the stored approval.
    """
    draft = await get_draft(session, user, draft_id)
    now = utcnow()
    if is_expired(draft, now):
        raise ApiError(410, "draft_expired", "This draft has expired. Plan the agent again.")
    if draft.state == DRAFT_CONSUMED:
        raise ApiError(409, "draft_already_used", "An agent was already created from this draft.")
    if approved_hash != draft.spec_hash:
        raise ApiError(
            409,
            "spec_hash_mismatch",
            "The draft you approved is not the draft on the server. Reload and review it again.",
        )
    if spec_hash(draft_spec(draft)) != draft.spec_hash:
        raise ApiError(409, "draft_stale", "This draft no longer matches its hash. Plan again.")
    if draft.validation.get("errors"):
        raise ApiError(
            422,
            "draft_not_creatable",
            "This draft has problems that prevent creating the agent: "
            + str(draft.validation["errors"][0]),
        )
    await agent_service.check_connection(session, user, draft.connection_id)
    ttl = timedelta(seconds=get_settings().draft_approval_ttl_seconds)
    reference = new_approval_ref()
    approval = DraftApproval(
        ref_hash=ref_hash(reference),
        owner_id=user.id,
        draft_id=draft.id,
        spec_hash=draft.spec_hash,
        operation=OPERATION_CREATE,
        policy_version=POLICY_VERSION,
        approved_via="studio",
        created_at=now,
        expires_at=min(now + ttl, draft.expires_at),
    )
    session.add(approval)
    draft.state = DRAFT_APPROVED
    await session.flush()
    return reference, approval


class _Contended(Exception):
    """A concurrent request won the race for this approval; retry to find its result."""


def _is_lock_error(exc: OperationalError) -> bool:
    text = str(exc.orig).lower()
    return "locked" in text or "busy" in text


async def create_agent_from_draft(
    sessionmaker: async_sessionmaker[AsyncSession],
    user_id: str,
    *,
    draft_id: str,
    approved_hash: str,
    approval_ref: str,
    idempotency_key: str,
) -> dict[str, Any]:
    """Create the agent from an approved draft, exactly once.

    In one transaction: replay check, approval check and consumption, agent and
    version creation, idempotency record and draft state. Returns identifiers and
    hashes (``replayed`` tells whether this was a retry of an earlier success).
    """
    idempotency.check_key(idempotency_key)
    payload_hash = idempotency.request_hash(
        {
            "operation": OPERATION_CREATE,
            "draft_id": draft_id,
            "approved_hash": approved_hash,
            "approval_ref_sha256": ref_hash(approval_ref),
        }
    )
    for attempt in range(_MAX_ATTEMPTS):
        try:
            async with sessionmaker() as session:
                try:
                    result = await _create_once(
                        session,
                        user_id,
                        draft_id=draft_id,
                        approved_hash=approved_hash,
                        approval_ref=approval_ref,
                        idempotency_key=idempotency_key,
                        payload_hash=payload_hash,
                    )
                    await session.commit()
                    return result
                except BaseException:
                    await session.rollback()
                    raise
        except (_Contended, IntegrityError) as exc:
            log.info("draft.create_contended", attempt=attempt, error=type(exc).__name__)
        except OperationalError as exc:
            if not _is_lock_error(exc):
                raise
            log.info("draft.create_locked", attempt=attempt)
        await asyncio.sleep(0.05 * (attempt + 1))
    raise ApiError(
        503,
        "busy",
        "The server is busy with the same request. Try again in a moment.",
    )


async def _create_once(
    session: AsyncSession,
    user_id: str,
    *,
    draft_id: str,
    approved_hash: str,
    approval_ref: str,
    idempotency_key: str,
    payload_hash: str,
) -> dict[str, Any]:
    user = await session.get(User, user_id)
    if user is None or user.disabled:
        raise ApiError(401, "authentication_required", "This account is no longer available.")
    record = await idempotency.find(session, user.id, OPERATION_CREATE, idempotency_key)
    if record is not None:
        return {**idempotency.replay(record, payload_hash), "replayed": True}

    draft = await get_draft(session, user, draft_id)
    approval = (
        await session.execute(
            select(DraftApproval).where(DraftApproval.ref_hash == ref_hash(approval_ref))
        )
    ).scalar_one_or_none()
    # Another person's approval answers exactly like a missing one.
    if approval is None or approval.owner_id != user.id:
        raise ApiError(
            404,
            "approval_not_found",
            "That approval reference is not valid. Approve the draft in Studio first.",
        )
    if approval.draft_id != draft.id or approval.operation != OPERATION_CREATE:
        raise ApiError(409, "approval_mismatch", "That approval was given for something else.")
    now = utcnow()
    if approval.consumed_at is not None:
        raise ApiError(
            409, "approval_used", "That approval was already used. Approve the draft again."
        )
    if approval.expires_at <= now:
        raise ApiError(410, "approval_expired", "That approval has expired. Approve it again.")
    if approved_hash != approval.spec_hash or approved_hash != draft.spec_hash:
        raise ApiError(
            409,
            "spec_hash_mismatch",
            "The specification hash does not match what was approved.",
        )
    if is_expired(draft, now):
        raise ApiError(410, "draft_expired", "This draft has expired. Plan the agent again.")
    if draft.state == DRAFT_CONSUMED:
        raise ApiError(409, "draft_already_used", "An agent was already created from this draft.")
    spec = draft_spec(draft)
    if spec_hash(spec) != draft.spec_hash:
        raise ApiError(409, "draft_stale", "This draft no longer matches its hash. Plan again.")
    await agent_service.check_connection(session, user, draft.connection_id)

    # Single use: only one transaction can flip consumed_at from NULL.
    consumed = await session.execute(
        update(DraftApproval)
        .where(DraftApproval.id == approval.id, DraftApproval.consumed_at.is_(None))
        .values(consumed_at=now)
    )
    if affected_rows(consumed) != 1:
        raise _Contended()

    agent, version = await agent_service.create_agent(
        session,
        user,
        spec,
        connection_id=draft.connection_id,
        template_id=draft.template_id,
        planner=draft.planner,
        note="Created from an approved draft",
    )
    if version.spec_hash != draft.spec_hash:  # the invariant this whole flow protects
        raise ApiError(500, "internal_error", "The stored specification did not match the draft.")
    response = {
        "agent_id": agent.id,
        "name": agent.name,
        "version": version.number,
        "spec_hash": version.spec_hash,
        "draft_id": draft.id,
        "runnable": version.runnable,
        "created_at": iso(version.created_at),
    }
    idempotency.remember(
        session,
        owner_id=user.id,
        operation=OPERATION_CREATE,
        key=idempotency_key,
        payload_hash=payload_hash,
        response=response,
        resource_id=agent.id,
    )
    draft.state = DRAFT_CONSUMED
    draft.agent_id = agent.id
    analytics.record(
        session,
        "agent_created",
        user.id,
        {"planner": draft.planner, "framework": agent.framework, "template": draft.template_id},
    )
    await session.flush()
    return {**response, "replayed": False}
