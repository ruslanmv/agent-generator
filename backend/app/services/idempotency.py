"""Idempotency keys for confirmed writes.

A key is scoped to ``(owner, operation)``. The first successful write stores its
result together with the hash of the request payload:

* same key, same payload → the stored result is returned again (nothing is written);
* same key, different payload → ``409 idempotency_conflict``;
* concurrent duplicates → the unique constraint on ``(owner, operation, key)`` lets
  exactly one transaction commit; the caller retries and replays the stored result.

Record the key in the same transaction as the write it protects.
"""

from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import utcnow
from app.db.models.consent import IdempotencyRecord
from app.errors import ApiError

#: Accepted key shape: 8 to 128 URL-safe characters (UUIDs fit).
KEY_PATTERN = re.compile(r"^[A-Za-z0-9._:-]{8,128}$")
#: How long a stored outcome is replayed.
RETENTION = timedelta(hours=24)


def request_hash(payload: dict[str, Any]) -> str:
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return "sha256:" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def check_key(key: str) -> None:
    if not KEY_PATTERN.match(key):
        raise ApiError(
            422,
            "idempotency_key_invalid",
            "The idempotency key must be 8 to 128 characters: letters, digits, '.', '_', ':' "
            "or '-'.",
        )


async def find(
    session: AsyncSession, owner_id: str, operation: str, key: str, *, now: datetime | None = None
) -> IdempotencyRecord | None:
    """The live record for this key, or ``None``. An expired record is removed."""
    stmt = select(IdempotencyRecord).where(
        IdempotencyRecord.owner_id == owner_id,
        IdempotencyRecord.operation == operation,
        IdempotencyRecord.key == key,
    )
    record = (await session.execute(stmt)).scalar_one_or_none()
    if record is not None and record.expires_at <= (now or utcnow()):
        await session.delete(record)
        await session.flush()
        return None
    return record


def replay(record: IdempotencyRecord, payload_hash: str) -> dict[str, Any]:
    """The stored result for a retried request, or a conflict if the payload changed."""
    if record.request_hash != payload_hash:
        raise ApiError(
            409,
            "idempotency_conflict",
            "This idempotency key was already used for a different request. Use a new key.",
        )
    return dict(record.response)


def remember(
    session: AsyncSession,
    *,
    owner_id: str,
    operation: str,
    key: str,
    payload_hash: str,
    response: dict[str, Any],
    resource_id: str | None,
) -> IdempotencyRecord:
    now = utcnow()
    record = IdempotencyRecord(
        owner_id=owner_id,
        operation=operation,
        key=key,
        request_hash=payload_hash,
        response=response,
        resource_id=resource_id,
        created_at=now,
        expires_at=now + RETENTION,
    )
    session.add(record)
    return record


async def purge_expired(session: AsyncSession, now: datetime | None = None) -> None:
    await session.execute(
        delete(IdempotencyRecord).where(IdempotencyRecord.expires_at <= (now or utcnow()))
    )
