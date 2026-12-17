"""User row.

One user per identity ``(provider, provider_user_id)``:

* ``github``   — GitHub OAuth.
* ``password`` — email + password (``password_hash`` is an Argon2id hash).
* ``local``    — the single built-in user of ``AG_AUTH_MODE=local``.
"""

from __future__ import annotations

from typing import Literal
from uuid import uuid4

from sqlalchemy import Boolean, Integer, String, UniqueConstraint, false
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin

Role = Literal["admin", "user"]
Provider = Literal["github", "password", "local"]


class User(Base, TimestampMixin):
    __tablename__ = "users"
    __table_args__ = (UniqueConstraint("provider", "provider_user_id", name="provider_identity"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    provider: Mapped[str] = mapped_column(String(16), nullable=False)
    provider_user_id: Mapped[str] = mapped_column(String(64), nullable=False)
    username: Mapped[str] = mapped_column(String(128), nullable=False)
    email: Mapped[str | None] = mapped_column(String(320), nullable=True)
    avatar_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    role: Mapped[str] = mapped_column(String(16), default="user", nullable=False)
    password_hash: Mapped[str | None] = mapped_column(String(255), nullable=True)
    #: Bumped to invalidate every token issued before (sign out everywhere).
    token_version: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0", nullable=False
    )
    disabled: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false(), nullable=False
    )

    def __repr__(self) -> str:  # pragma: no cover - trivial
        return f"<User {self.username!r} role={self.role}>"
