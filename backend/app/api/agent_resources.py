"""An agent's documents (knowledge) and credentials (secrets)."""

from __future__ import annotations

import json
import re
from typing import Annotated

from agent_generator.agent_runtime.knowledge import SUPPORTED_EXTENSIONS
from agent_generator.agent_runtime.tools import required_credentials
from fastapi import APIRouter, Depends, File, Path, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.user import User
from app.db.session import get_session
from app.errors import ApiError
from app.secrets import get_secrets_backend
from app.security.deps import get_current_user
from app.services import agents as agent_service
from app.services import analytics, knowledge
from app.settings import get_settings

router = APIRouter(prefix="/api/v1/agents/{agent_id}", tags=["agents"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_session)]

# Names become environment variables for the agent's tools.
_KEY_RE = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")
_RESERVED_PREFIXES = ("AGENT_LLM_", "AG_", "PYTHON", "LD_", "DYLD_")
_RESERVED_NAMES = {"PATH", "HOME", "AGENT_ALLOW_PRIVATE_NETWORK"}
MAX_SECRET_LENGTH = 8192


class KnowledgeFileOut(BaseModel):
    id: str
    filename: str
    size_bytes: int
    #: ``ready`` — searchable. ``failed`` — could not be read; see ``error``.
    status: str
    error: str | None
    passages: int
    created_at: str


class KnowledgeOut(BaseModel):
    enabled: bool
    files: list[KnowledgeFileOut]
    total_bytes: int
    max_bytes: int
    max_files: int
    max_file_bytes: int
    accepted_types: list[str]


class SearchIn(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    top_k: int = Field(default=4, ge=1, le=20)


class PassageOut(BaseModel):
    document: str
    locator: str
    text: str
    score: float


class SecretOut(BaseModel):
    key: str
    version: int


class SecretsOut(BaseModel):
    #: Credential names the agent's tools need.
    required: list[str]
    #: Names that are set. Values are never returned.
    items: list[SecretOut]


class SecretIn(BaseModel):
    value: str = Field(min_length=1, max_length=MAX_SECRET_LENGTH)


def _check_key(key: str) -> None:
    if not _KEY_RE.match(key):
        raise ApiError(
            422,
            "secret_name_invalid",
            "Use capital letters, digits and underscores, starting with a letter "
            "(for example AGENT_WEBHOOK_URL).",
        )
    if key in _RESERVED_NAMES or key.startswith(_RESERVED_PREFIXES):
        raise ApiError(
            422, "secret_name_reserved", f"'{key}' is reserved and cannot be set as a secret."
        )


# ── knowledge ────────────────────────────────────────────────────────


@router.get("/knowledge", response_model=KnowledgeOut)
async def list_knowledge(agent_id: str, user: CurrentUser, session: Db) -> KnowledgeOut:
    agent = await agent_service.get_agent(session, user, agent_id)
    settings = get_settings()
    files = await knowledge.list_files(session, agent.id)
    enabled = False
    if agent.current_version_id:
        version = await agent_service.get_version(session, agent)
        enabled = bool((json.loads(version.spec_json).get("knowledge") or {}).get("enabled"))
    return KnowledgeOut(
        enabled=enabled,
        files=[KnowledgeFileOut(**knowledge.file_summary(f)) for f in files],
        total_bytes=sum(f.size_bytes for f in files),
        max_bytes=settings.max_knowledge_bytes_per_agent,
        max_files=settings.max_knowledge_files_per_agent,
        max_file_bytes=settings.max_upload_bytes,
        accepted_types=[e.lstrip(".") for e in SUPPORTED_EXTENSIONS],
    )


@router.post("/knowledge", response_model=KnowledgeFileOut, status_code=201)
async def upload_knowledge(
    agent_id: str,
    user: CurrentUser,
    session: Db,
    file: Annotated[UploadFile, File(description="PDF, TXT, MD or CSV.")],
) -> KnowledgeFileOut:
    """Attach a document. It is private to this agent and its owner.

    The response reports whether the text could be extracted (``status``).
    """
    agent = await agent_service.get_agent(session, user, agent_id)
    limit = get_settings().max_upload_bytes
    # Read one byte past the limit so oversized uploads are rejected without buffering them.
    data = await file.read(limit + 1)
    row = await knowledge.ingest(session, agent, user, file.filename, data)
    analytics.record(session, "knowledge_uploaded", user.id, {"status": row.status})
    return KnowledgeFileOut(**knowledge.file_summary(row))


@router.delete("/knowledge/{file_id}", status_code=204, response_class=Response)
async def delete_knowledge(agent_id: str, file_id: str, user: CurrentUser, session: Db) -> Response:
    agent = await agent_service.get_agent(session, user, agent_id)
    await knowledge.delete_file(session, agent.id, file_id)
    return Response(status_code=204)


@router.post("/knowledge/search", response_model=list[PassageOut])
async def search_knowledge(
    agent_id: str, body: SearchIn, user: CurrentUser, session: Db
) -> list[PassageOut]:
    """Try a search against the agent's documents — the same retrieval the agent uses."""
    agent = await agent_service.get_agent(session, user, agent_id)
    return [
        PassageOut(**hit)
        for hit in await knowledge.search(session, agent.id, body.query, body.top_k)
    ]


# ── secrets ──────────────────────────────────────────────────────────


@router.get("/secrets", response_model=SecretsOut)
async def list_secrets(agent_id: str, user: CurrentUser, session: Db) -> SecretsOut:
    agent = await agent_service.get_agent(session, user, agent_id)
    required: list[str] = []
    if agent.current_version_id:
        version = await agent_service.get_version(session, agent)
        if version.runnable:
            required = required_credentials(json.loads(version.spec_json))
    records = await get_secrets_backend().list(agent.id)
    return SecretsOut(
        required=required, items=[SecretOut(key=r.key, version=r.version) for r in records]
    )


@router.put("/secrets/{key}", response_model=SecretOut)
async def put_secret(
    agent_id: str,
    key: Annotated[str, Path(max_length=64)],
    body: SecretIn,
    user: CurrentUser,
    session: Db,
) -> SecretOut:
    """Set or replace a secret. The value can never be read back."""
    _check_key(key)
    agent = await agent_service.get_agent(session, user, agent_id)
    record = await get_secrets_backend().put(agent.id, key, body.value)
    return SecretOut(key=record.key, version=record.version)


@router.delete("/secrets/{key}", status_code=204, response_class=Response)
async def delete_secret(
    agent_id: str, key: Annotated[str, Path(max_length=64)], user: CurrentUser, session: Db
) -> Response:
    _check_key(key)
    agent = await agent_service.get_agent(session, user, agent_id)
    if not await get_secrets_backend().delete(agent.id, key):
        raise ApiError(404, "secret_not_found", "That secret is not set.")
    return Response(status_code=204)
