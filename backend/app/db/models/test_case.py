"""Saved Test Lab cases.

A test case is an input plus a list of declarative assertions, owned by one user and
attached to one agent. Running a case creates an ordinary, real run (``kind="test"``);
the assertions are then evaluated against that run's stored result and events.
"""

from __future__ import annotations

from typing import Any
from uuid import uuid4

from sqlalchemy import ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from app.db.base import Base, TimestampMixin


class TestCase(Base, TimestampMixin):
    __tablename__ = "test_cases"
    __test__ = False  # not a pytest test class

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    agent_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    owner_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    #: The input the agent is run on.
    input: Mapped[str] = mapped_column(Text, nullable=False)
    #: Validated assertion objects (see ``app.services.test_lab``).
    assertions: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False)
    #: What a person should look for that cannot be checked automatically.
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    #: ``manual`` or ``suggested`` (saved from a suggestion derived from the specification).
    source: Mapped[str] = mapped_column(
        String(16), default="manual", server_default="manual", nullable=False
    )
    #: The latest run started from this case (a plain reference: runs expire by retention).
    last_run_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    #: Evaluation of ``last_run_id`` once it finished.
    last_result: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
