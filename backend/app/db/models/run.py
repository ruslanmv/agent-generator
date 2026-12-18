"""Run + RunEvent rows.

A *run* is one execution of one immutable agent version. It is also the durable job:
the supervisor claims ``queued`` rows, so queued work survives a restart.

Status transitions::

    queued → preparing → running ⇄ waiting_for_approval
                              └→ succeeded | failed | cancelled | timed_out

``pending`` is the pre-1.0 name for ``queued`` and is treated the same.
"""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from sqlalchemy import Boolean, ForeignKey, Index, String, Text, false
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.types import JSON

from app.db.base import Base, TimestampMixin

if TYPE_CHECKING:
    from app.db.models.project import Project

QUEUED = "queued"
PREPARING = "preparing"
RUNNING = "running"
WAITING = "waiting_for_approval"
SUCCEEDED = "succeeded"
FAILED = "failed"
CANCELLED = "cancelled"
TIMED_OUT = "timed_out"

ACTIVE_STATES = (PREPARING, RUNNING, WAITING)
OPEN_STATES = (QUEUED, "pending", *ACTIVE_STATES)
TERMINAL_STATES = (SUCCEEDED, FAILED, CANCELLED, TIMED_OUT)


class Run(Base, TimestampMixin):
    __tablename__ = "runs"
    __table_args__ = (
        Index("ix_runs_project_created", "project_id", "created_at"),
        Index("ix_runs_status", "status"),
        Index("ix_runs_owner_created", "owner_id", "created_at"),
        Index("ix_runs_conversation", "conversation_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    owner_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    status: Mapped[str] = mapped_column(String(32), default=QUEUED, nullable=False)
    #: The user's input for this run.
    prompt: Mapped[str | None] = mapped_column(Text, nullable=True)
    #: Human-readable failure message (safe to show).
    error: Mapped[str | None] = mapped_column(Text, nullable=True)

    # ── 1.0 ─────────────────────────────────────────────────────────────
    version_id: Mapped[str | None] = mapped_column(
        ForeignKey("agent_versions.id", ondelete="CASCADE"), nullable=True
    )
    #: ``run`` (one-off), ``chat`` (a turn in a conversation), ``api`` (published key),
    #: ``test`` (a saved Test Lab case).
    kind: Mapped[str] = mapped_column(
        String(16), default="run", server_default="run", nullable=False
    )
    conversation_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    #: Model id and connection actually used (recorded, never substituted).
    model: Mapped[str | None] = mapped_column(String(128), nullable=True)
    connection_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    output: Mapped[str | None] = mapped_column(Text, nullable=True)
    #: ``{"citations": [...], "task_outputs": {...}, "tool_calls": n}``
    result: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    #: Token usage as measured by the provider (``measured: false`` when not reported).
    usage: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    retry_of: Mapped[str | None] = mapped_column(String(36), nullable=True)
    cancel_requested: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false(), nullable=False
    )
    #: Dry run: the runtime refuses every tool that changes external systems.
    dry_run: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false(), nullable=False
    )
    worker_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    heartbeat_at: Mapped[datetime | None] = mapped_column(nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(nullable=True)

    project: Mapped[Project] = relationship(lazy="joined")
    events: Mapped[list[RunEvent]] = relationship(
        back_populates="run",
        cascade="all, delete-orphan",
        passive_deletes=True,
        order_by="RunEvent.seq",
        lazy="select",
    )


class RunEvent(Base):
    """One event in a run's stream.

    ``seq`` is a monotonic per-run counter so clients can resume after a reconnect:
    ``GET /api/v1/runs/{id}/events?after=N``.
    """

    __tablename__ = "run_events"
    __table_args__ = (Index("ix_run_events_run_seq", "run_id", "seq", unique=True),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    run_id: Mapped[str] = mapped_column(
        ForeignKey("runs.id", ondelete="CASCADE"), nullable=False, index=True
    )
    seq: Mapped[int] = mapped_column(nullable=False)
    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    created_at: Mapped[str] = mapped_column(String(40), nullable=False)

    run: Mapped[Run] = relationship(back_populates="events")
