"""Database secrets backend.

Values are encrypted with Fernet (AES-128-CBC + HMAC-SHA256) under ``AG_SECRETS_KEY``
before they reach the database, so a database dump alone does not reveal them. The
scope is bound into the token, so a ciphertext copied to another scope fails to
decrypt.

Outside production, a key is generated on first use and kept in
``<AG_DATA_DIR>/secrets.key`` so local setups work without configuration. Production
requires ``AG_SECRETS_KEY`` (enforced at startup).
"""

from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

import structlog
from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import delete, select

from app.db.models.platform import StoredSecret
from app.db.session import affected_rows, get_sessionmaker
from app.secrets.base import SecretRecord, SecretsBackend
from app.settings import get_settings

log = structlog.get_logger("secrets")


class SecretsKeyError(RuntimeError):
    """The encryption key is missing or cannot decrypt a stored value."""


def _load_or_create_dev_key(data_dir: Path) -> str:
    path = data_dir / "secrets.key"
    if path.exists():
        return path.read_text(encoding="utf-8").strip()
    data_dir.mkdir(parents=True, exist_ok=True)
    key = Fernet.generate_key().decode("ascii")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    try:
        fd = os.open(path, flags, 0o600)
    except FileExistsError:
        return path.read_text(encoding="utf-8").strip()
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(key)
    log.warning("secrets.dev_key_created", path=str(path))
    return key


@lru_cache(maxsize=1)
def _fernet() -> Fernet:
    settings = get_settings()
    key = settings.secrets_key
    if not key:
        if settings.env == "prod":
            raise SecretsKeyError("AG_SECRETS_KEY is not set.")
        key = _load_or_create_dev_key(settings.data_dir)
    try:
        return Fernet(key.encode("ascii"))
    except (ValueError, TypeError) as exc:
        raise SecretsKeyError(
            "AG_SECRETS_KEY is not a valid Fernet key (32 url-safe base64 bytes)."
        ) from exc


def reset_key_cache() -> None:
    _fernet.cache_clear()


def _seal(scope: str, value: str) -> str:
    return _fernet().encrypt(f"{scope}\x00{value}".encode()).decode("ascii")


def _open(scope: str, ciphertext: str) -> str:
    try:
        plain = _fernet().decrypt(ciphertext.encode("ascii")).decode("utf-8")
    except InvalidToken as exc:
        raise SecretsKeyError(
            "A stored secret cannot be decrypted with the current AG_SECRETS_KEY."
        ) from exc
    bound, _, value = plain.partition("\x00")
    if bound != scope:
        raise SecretsKeyError("A stored secret does not belong to this scope.")
    return value


class DbSecretsBackend(SecretsBackend):
    name = "db"

    async def put(self, project_id: str, key: str, value: str) -> SecretRecord:
        sealed = _seal(project_id, value)
        async with get_sessionmaker()() as session:
            row = (
                await session.execute(
                    select(StoredSecret).where(
                        StoredSecret.scope == project_id, StoredSecret.key == key
                    )
                )
            ).scalar_one_or_none()
            if row is None:
                row = StoredSecret(scope=project_id, key=key, ciphertext=sealed, version=1)
                session.add(row)
            else:
                row.ciphertext = sealed
                row.version += 1
            await session.commit()
            return SecretRecord(key=key, version=row.version)

    async def get(self, project_id: str, key: str) -> str | None:
        async with get_sessionmaker()() as session:
            row = (
                await session.execute(
                    select(StoredSecret).where(
                        StoredSecret.scope == project_id, StoredSecret.key == key
                    )
                )
            ).scalar_one_or_none()
        return None if row is None else _open(project_id, row.ciphertext)

    async def list(self, project_id: str) -> list[SecretRecord]:
        async with get_sessionmaker()() as session:
            rows = (
                await session.execute(
                    select(StoredSecret.key, StoredSecret.version)
                    .where(StoredSecret.scope == project_id)
                    .order_by(StoredSecret.key)
                )
            ).all()
        return [SecretRecord(key=k, version=v) for k, v in rows]

    async def delete(self, project_id: str, key: str) -> bool:
        async with get_sessionmaker()() as session:
            result = await session.execute(
                delete(StoredSecret).where(
                    StoredSecret.scope == project_id, StoredSecret.key == key
                )
            )
            await session.commit()
        return bool(affected_rows(result))

    async def delete_scope(self, project_id: str) -> int:
        async with get_sessionmaker()() as session:
            result = await session.execute(
                delete(StoredSecret).where(StoredSecret.scope == project_id)
            )
            await session.commit()
        return affected_rows(result)
