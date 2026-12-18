"""Drafts, human approvals and idempotency records (v0.3.0, MCP milestone M1).

* :class:`AgentDraft` — a planned specification waiting for review. Created by a
  planner (today: the MCP ``agent_plan`` tool), private to its owner and short-lived.
* :class:`DraftApproval` — proof that a signed-in person approved one exact draft
  hash in Studio. Single use, expiring, bound to the owner, the draft, the spec hash
  and the operation. Only the SHA-256 of the reference handed to the person is stored.
* :class:`IdempotencyRecord` — the outcome of a confirmed write, keyed by
  ``(owner, operation, key)``, so a client retry returns the first result instead of
  writing twice.

None of these rows is ever created from model-generated arguments alone: drafts carry
their planner provenance, approvals are created only by an authenticated Studio
request (``POST /api/v1/drafts/{id}/approve``).
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import ForeignKey, Index, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from app.db.base import Base, utcnow


def _uuid() -> str:
    return str(uuid4())


#: Draft states. ``consumed`` means an agent was created from it.
DRAFT_AWAITING_REVIEW = "awaiting_review"
DRAFT_APPROVED = "approved"
DRAFT_CONSUMED = "consumed"


class AgentDraft(Base):
    """A planned specification waiting for human review. Never runs, never exports."""

    __tablename__ = "agent_drafts"
    __table_args__ = (Index("ix_agent_drafts_owner_created", "owner_id", "created_at"),)

    #: Opaque, unguessable identifier (``drf_…``).
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    owner_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    #: Canonical JSON of the specification, exactly as hashed.
    spec_json: Mapped[str] = mapped_column(Text, nullable=False)
    spec_hash: Mapped[str] = mapped_column(String(80), nullable=False)
    #: ``model``, ``rules`` or ``template``.
    planner: Mapped[str] = mapped_column(String(16), nullable=False)
    #: How the draft was made: planner, detail, model, usage, source, client.
    provenance: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    #: Model connection chosen when planning (not part of the specification).
    connection_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    template_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    #: ``{"errors": [...], "warnings": [...], "runnable": bool}`` at planning time.
    validation: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    state: Mapped[str] = mapped_column(String(24), default=DRAFT_AWAITING_REVIEW, nullable=False)
    #: The agent created from this draft (set when ``state`` is ``consumed``).
    agent_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(default=utcnow, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(nullable=False, index=True)


class DraftApproval(Base):
    """A person's approval of one exact draft hash, for one operation. Single use."""

    __tablename__ = "draft_approvals"
    __table_args__ = (Index("ix_draft_approvals_owner_created", "owner_id", "created_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    #: SHA-256 (hex) of the opaque reference shown to the person. The reference
    #: itself is never stored.
    ref_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    owner_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    draft_id: Mapped[str] = mapped_column(
        ForeignKey("agent_drafts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    #: The exact specification hash the person saw and approved.
    spec_hash: Mapped[str] = mapped_column(String(80), nullable=False)
    #: What the approval allows (``agent_create``).
    operation: Mapped[str] = mapped_column(String(32), nullable=False)
    #: Consent rules in force when approved (see ``app.services.drafts.POLICY_VERSION``).
    policy_version: Mapped[str] = mapped_column(String(32), nullable=False)
    #: How the approval was given (``studio``).
    approved_via: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(default=utcnow, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(nullable=False, index=True)
    consumed_at: Mapped[datetime | None] = mapped_column(nullable=True)


class IdempotencyRecord(Base):
    """The stored outcome of one confirmed write, for safe client retries."""

    __tablename__ = "idempotency_records"
    __table_args__ = (UniqueConstraint("owner_id", "operation", "key", name="owner_operation_key"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    owner_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    operation: Mapped[str] = mapped_column(String(32), nullable=False)
    key: Mapped[str] = mapped_column(String(128), nullable=False)
    #: ``sha256:<hex>`` of the canonical request payload.
    request_hash: Mapped[str] = mapped_column(String(80), nullable=False)
    #: The result returned the first time (identifiers and hashes only).
    response: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    resource_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(default=utcnow, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(nullable=False, index=True)
