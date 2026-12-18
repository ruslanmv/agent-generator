"""Agent rows.

The ``projects`` table predates the 1.0 product and is kept so existing data survives:
a *project* row **is** an agent. What the agent does is defined by its immutable
versions (:class:`app.db.models.platform.AgentVersion`); the row only holds identity,
ownership and bindings that can change without a new version (the model connection,
publishing).

``state`` and :class:`ProjectFile` are legacy (pre-1.0 wizard) and are no longer written.
"""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from sqlalchemy import ForeignKey, Index, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.types import JSON

from app.db.base import Base, TimestampMixin

if TYPE_CHECKING:
    from app.db.models.user import User


class Project(Base, TimestampMixin):
    __tablename__ = "projects"
    __table_args__ = (Index("ix_projects_owner_updated", "owner_id", "updated_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    owner_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)

    framework: Mapped[str] = mapped_column(String(32), nullable=False)
    hyperscaler: Mapped[str | None] = mapped_column(String(16), nullable=True)
    pattern: Mapped[str | None] = mapped_column(String(16), nullable=True)
    model: Mapped[str | None] = mapped_column(String(128), nullable=True)
    state: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    visibility: Mapped[str] = mapped_column(String(16), default="private", nullable=False)

    # ── 1.0 ─────────────────────────────────────────────────────────────
    #: The version that runs. ``None`` only for legacy rows without a specification.
    current_version_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    #: Model connection used to run the agent (not part of the specification).
    connection_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    template_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    #: SHA-256 of the publish key. Set while the agent is published as an API.
    publish_key_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    publish_key_hint: Mapped[str | None] = mapped_column(String(16), nullable=True)
    published_at: Mapped[datetime | None] = mapped_column(nullable=True)
    #: The version published calls run. Set when publishing; ``None`` for rows published
    #: before pinning existed (those calls follow the current version).
    published_version_id: Mapped[str | None] = mapped_column(String(36), nullable=True)

    owner: Mapped[User] = relationship(lazy="joined")
    files: Mapped[list[ProjectFile]] = relationship(
        back_populates="project", cascade="all, delete-orphan", passive_deletes=True, lazy="select"
    )


class ProjectFile(Base, TimestampMixin):
    """Legacy (pre-1.0). Version files now live on ``AgentVersion.files``."""

    __tablename__ = "project_files"
    __table_args__ = (Index("ix_project_files_project_path", "project_id", "path", unique=True),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    path: Mapped[str] = mapped_column(String(512), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)

    project: Mapped[Project] = relationship(back_populates="files")
