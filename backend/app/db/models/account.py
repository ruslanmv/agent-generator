"""Account-scoped data: preferences and personal templates.

Both belong to exactly one user and are removed with the account. Neither changes an
existing agent: preferences pre-fill new agents, and a personal template is a private
copy of a specification that new agents can start from.
"""

from __future__ import annotations

from typing import Any
from uuid import uuid4

from sqlalchemy import ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from app.db.base import Base, TimestampMixin


class UserPreferences(Base, TimestampMixin):
    """One row per user: the validated preferences document (see ``app.api.account``)."""

    __tablename__ = "user_preferences"

    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    data: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)


class PersonalTemplate(Base, TimestampMixin):
    """A user's own starting point: a validated specification saved under a name.

    ``spec_json`` is canonical JSON, exactly as hashed into ``spec_hash``. The source
    agent and version are provenance only (no foreign key): deleting the agent keeps the
    template.
    """

    __tablename__ = "personal_templates"
    __table_args__ = (Index("ix_personal_templates_owner_created", "owner_id", "created_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    owner_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    description: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    spec_json: Mapped[str] = mapped_column(Text, nullable=False)
    spec_hash: Mapped[str] = mapped_column(String(80), nullable=False)
    source_agent_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    source_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
