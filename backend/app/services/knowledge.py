"""Knowledge: documents attached to one agent.

Files and their extracted text live in the database, scoped to the agent and its
owner. Every query filters by agent id, and the agent itself is loaded through an
ownership check, so one user's documents are never visible to another.
"""

from __future__ import annotations

import asyncio
import hashlib
import re
import unicodedata
from dataclasses import asdict
from pathlib import Path
from typing import Any
from uuid import uuid4

from agent_generator.agent_runtime.knowledge import (
    SUPPORTED_EXTENSIONS,
    IngestError,
    KnowledgeIndex,
    chunk_segments,
    extension_of,
    extract_segments,
)
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import undefer

from app.db.base import iso
from app.db.models.platform import KnowledgeFile
from app.db.models.project import Project
from app.db.models.user import User
from app.db.session import affected_rows
from app.errors import ApiError
from app.settings import get_settings

READY = "ready"
FAILED = "failed"

_UNSAFE = re.compile(r'[\x00-\x1f\x7f<>:"/\\|?*]')


def safe_filename(name: str | None) -> str:
    """Reduce an uploaded name to a plain file name (no directories, no control chars)."""
    raw = unicodedata.normalize("NFC", name or "").replace("\\", "/").split("/")[-1]
    cleaned = _UNSAFE.sub("_", raw).strip().strip(".")
    if not cleaned or cleaned in (".", ".."):
        raise ApiError(422, "filename_invalid", "The file needs a name.")
    stem, ext = Path(cleaned).stem[:180], Path(cleaned).suffix[:16]
    return f"{stem}{ext}"


def _extract(file_id: str, filename: str, data: bytes) -> list[dict[str, Any]]:
    segments = extract_segments(filename, data)
    return [asdict(c) for c in chunk_segments(segments, doc_id=file_id, document=filename)]


async def usage(session: AsyncSession, agent_id: str) -> tuple[int, int]:
    stmt = select(func.count(), func.coalesce(func.sum(KnowledgeFile.size_bytes), 0)).where(
        KnowledgeFile.agent_id == agent_id
    )
    count, total = (await session.execute(stmt)).one()
    return int(count), int(total)


async def ingest(
    session: AsyncSession, agent: Project, user: User, filename: str | None, data: bytes
) -> KnowledgeFile:
    settings = get_settings()
    name = safe_filename(filename)
    extension = extension_of(name)
    if extension not in SUPPORTED_EXTENSIONS:
        raise ApiError(
            415,
            "unsupported_file_type",
            f"'{extension or name}' files are not supported. Upload "
            f"{', '.join(e.lstrip('.').upper() for e in SUPPORTED_EXTENSIONS)}.",
        )
    if len(data) > settings.max_upload_bytes:
        raise ApiError(
            413,
            "file_too_large",
            f"The file is larger than the {settings.max_upload_bytes // (1024 * 1024)} MB limit.",
        )
    if not data:
        raise ApiError(422, "file_empty", "The file is empty.")
    count, total = await usage(session, agent.id)
    if count >= settings.max_knowledge_files_per_agent:
        raise ApiError(
            409,
            "knowledge_file_limit",
            f"An agent can hold {settings.max_knowledge_files_per_agent} files. Delete one first.",
        )
    if total + len(data) > settings.max_knowledge_bytes_per_agent:
        raise ApiError(
            409,
            "knowledge_size_limit",
            "This agent's knowledge storage is full. Delete a file first.",
        )
    duplicate = (
        await session.execute(
            select(KnowledgeFile.id).where(
                KnowledgeFile.agent_id == agent.id, KnowledgeFile.filename == name
            )
        )
    ).first()
    if duplicate is not None:
        raise ApiError(
            409,
            "file_exists",
            f"'{name}' is already attached. Delete it before uploading it again.",
        )

    file_id = str(uuid4())
    status, error, chunks = READY, None, []
    try:
        chunks = await asyncio.to_thread(_extract, file_id, name, data)
    except IngestError as exc:
        status, error = FAILED, str(exc)
    row = KnowledgeFile(
        id=file_id,
        agent_id=agent.id,
        owner_id=user.id,
        filename=name,
        size_bytes=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        status=status,
        error=error,
        chunk_count=len(chunks),
        # A file that could not be read is not kept.
        data=data if status == READY else b"",
        chunks=chunks,
    )
    session.add(row)
    await session.flush()
    return row


async def list_files(session: AsyncSession, agent_id: str) -> list[KnowledgeFile]:
    stmt = (
        select(KnowledgeFile)
        .where(KnowledgeFile.agent_id == agent_id)
        .order_by(KnowledgeFile.created_at, KnowledgeFile.filename)
    )
    return list((await session.execute(stmt)).scalars().all())


async def delete_file(session: AsyncSession, agent_id: str, file_id: str) -> None:
    result = await session.execute(
        delete(KnowledgeFile).where(KnowledgeFile.id == file_id, KnowledgeFile.agent_id == agent_id)
    )
    if not affected_rows(result):
        raise ApiError(404, "file_not_found", "That file does not exist.")


async def _ready_files(
    session: AsyncSession, agent_id: str, *, with_data: bool
) -> list[KnowledgeFile]:
    stmt = (
        select(KnowledgeFile)
        .where(KnowledgeFile.agent_id == agent_id, KnowledgeFile.status == READY)
        .order_by(KnowledgeFile.created_at, KnowledgeFile.filename)
        .options(undefer(KnowledgeFile.chunks))
    )
    if with_data:
        stmt = stmt.options(undefer(KnowledgeFile.data))
    return list((await session.execute(stmt)).scalars().all())


async def build_index(session: AsyncSession, agent_id: str) -> KnowledgeIndex:
    files = await _ready_files(session, agent_id, with_data=False)
    return KnowledgeIndex([chunk for f in files for chunk in f.chunks])


async def search(
    session: AsyncSession, agent_id: str, query: str, top_k: int
) -> list[dict[str, Any]]:
    index = await build_index(session, agent_id)
    hits = await asyncio.to_thread(index.search, query, top_k)
    return [
        {
            "document": chunk.document,
            "locator": chunk.locator,
            "text": chunk.text,
            "score": round(float(score), 4),
        }
        for chunk, score in hits
    ]


def _write_knowledge(
    root: Path, chunks: list[dict[str, Any]], tables: list[tuple[str, bytes]]
) -> None:
    KnowledgeIndex(chunks).save(root / "index.json")
    files_dir = root / "files"
    files_dir.mkdir(parents=True, exist_ok=True)
    for name, data in tables:
        (files_dir / Path(name).name).write_bytes(data)


async def materialize(session: AsyncSession, agent_id: str, workdir: Path) -> tuple[str, str]:
    """Write the agent's search index and CSV tables into a run's private directory."""
    files = await _ready_files(session, agent_id, with_data=True)
    chunks = [chunk for f in files for chunk in f.chunks]
    tables = [(f.filename, f.data) for f in files if extension_of(f.filename) == ".csv"]
    root = workdir / "knowledge"
    await asyncio.to_thread(_write_knowledge, root, chunks, tables)
    return str(root / "index.json"), str(root / "files")


def file_summary(row: KnowledgeFile) -> dict[str, Any]:
    return {
        "id": row.id,
        "filename": row.filename,
        "size_bytes": row.size_bytes,
        "status": row.status,
        "error": row.error,
        "passages": row.chunk_count,
        "created_at": iso(row.created_at),
    }
