"""Tables introduced with the 1.0 product."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import (
    Boolean,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    event,
)
from sqlalchemy.orm import Mapped, deferred, mapped_column
from sqlalchemy.types import JSON

from app.db.base import Base, TimestampMixin, utcnow


def _uuid() -> str:
    return str(uuid4())


class AgentVersion(Base):
    """An immutable snapshot of an agent: the approved specification and its files.

    Rows are never updated. Editing an agent creates the next version.
    """

    __tablename__ = "agent_versions"
    __table_args__ = (UniqueConstraint("agent_id", "number", name="agent_number"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    agent_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    number: Mapped[int] = mapped_column(Integer, nullable=False)
    #: Canonical JSON of the approved specification, exactly as hashed.
    spec_json: Mapped[str] = mapped_column(Text, nullable=False)
    spec_hash: Mapped[str] = mapped_column(String(80), nullable=False)
    #: ``{path: content}`` of the generated project.
    files: Mapped[dict[str, str]] = deferred(mapped_column(JSON, nullable=False))
    manifest: Mapped[dict[str, Any]] = deferred(mapped_column(JSON, nullable=False))
    #: ``{"errors": [...], "warnings": [...]}`` from generation-time validation.
    validation: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    runnable: Mapped[bool] = mapped_column(Boolean, nullable=False)
    engine_version: Mapped[str] = mapped_column(String(32), nullable=False)
    runtime_version: Mapped[str] = mapped_column(String(32), nullable=False)
    #: How the specification was drafted: ``model``, ``rules``, ``template`` or ``manual``.
    planner: Mapped[str | None] = mapped_column(String(16), nullable=True)
    note: Mapped[str | None] = mapped_column(String(280), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(default=utcnow, nullable=False)


@event.listens_for(AgentVersion, "before_update")
def _versions_are_immutable(*_: Any) -> None:  # noqa: ANN401 — SQLAlchemy event signature
    raise RuntimeError("Agent versions are immutable; create a new version instead.")


class ProviderConnection(Base, TimestampMixin):
    """A user's connection to an OpenAI-compatible model endpoint.

    The API key is never stored here: it lives in the secrets backend under the
    scope ``provider:<id>``.
    """

    __tablename__ = "provider_connections"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    owner_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    #: ``api_key`` (hosted endpoint + key), ``local`` (Ollama and similar), ``ollabridge``.
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    base_url: Mapped[str] = mapped_column(String(512), nullable=False)
    default_model: Mapped[str | None] = mapped_column(String(128), nullable=True)
    has_key: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    #: Result of the last diagnostics run (no credentials).
    last_test: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)


class StoredSecret(Base, TimestampMixin):
    """A secret value encrypted with ``AG_SECRETS_KEY`` (``db`` secrets backend)."""

    __tablename__ = "stored_secrets"
    __table_args__ = (UniqueConstraint("scope", "key", name="scope_key"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    scope: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    key: Mapped[str] = mapped_column(String(128), nullable=False)
    ciphertext: Mapped[str] = mapped_column(Text, nullable=False)
    version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)


class KnowledgeFile(Base, TimestampMixin):
    """A document attached to one agent. Private to the agent's owner."""

    __tablename__ = "knowledge_files"
    __table_args__ = (Index("ix_knowledge_files_agent_created", "agent_id", "created_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    agent_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    owner_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    #: ``ready`` or ``failed``.
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    chunk_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    data: Mapped[bytes] = deferred(mapped_column(LargeBinary, nullable=False))
    #: Extracted, chunked text (list of chunk dicts) used to build the search index.
    chunks: Mapped[list[dict[str, Any]]] = deferred(mapped_column(JSON, nullable=False))


class RunApproval(Base):
    """A sensitive tool call waiting for (or decided by) a person."""

    __tablename__ = "run_approvals"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    run_id: Mapped[str] = mapped_column(
        ForeignKey("runs.id", ondelete="CASCADE"), nullable=False, index=True
    )
    #: Identifier the worker uses for this request.
    request_id: Mapped[str] = mapped_column(String(64), nullable=False)
    tool: Mapped[str] = mapped_column(String(64), nullable=False)
    task_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    arguments: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    #: ``pending``, ``approved``, ``declined`` or ``expired``.
    status: Mapped[str] = mapped_column(String(16), default="pending", nullable=False)
    reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    decided_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    #: Set once the decision has been handed to the worker.
    delivered: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(default=utcnow, nullable=False)
    decided_at: Mapped[datetime | None] = mapped_column(nullable=True)


class ProductEvent(Base):
    """Product analytics: what happened, never what was said.

    ``props`` holds counters and enumerations only (framework, template id, status).
    Prompts, outputs, file names and credentials are never recorded.
    """

    __tablename__ = "product_events"
    __table_args__ = (Index("ix_product_events_name_created", "name", "created_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(64), nullable=False)
    user_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True
    )
    props: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(default=utcnow, nullable=False)


class RevokedToken(Base):
    """A token that was signed out before it expired."""

    __tablename__ = "revoked_tokens"

    jti: Mapped[str] = mapped_column(String(36), primary_key=True)
    expires_at: Mapped[datetime] = mapped_column(nullable=False, index=True)
