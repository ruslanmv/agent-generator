"""MatrixHub catalogue (read-only proxy).

Available only when ``AG_MATRIX_HUB_URL`` is configured. Without it the endpoints
answer ``503 marketplace_not_configured`` — there is no sample data.

Publishing to MatrixHub is not part of this release; ``/api/v1/capabilities`` reports
that target as unavailable.
"""

from __future__ import annotations

import time
from typing import Annotated, Any

import httpx
import structlog
from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ValidationError

from app.db.models.user import User
from app.errors import ApiError
from app.security.deps import get_current_user
from app.settings import Settings, get_settings

router = APIRouter(prefix="/api/v1/marketplace", tags=["marketplace"])
log = structlog.get_logger("marketplace")

_CACHE_TTL_SECONDS = 60
_cache: dict[str, tuple[float, Any]] = {}


class MarketplaceAgent(BaseModel):
    id: str
    name: str
    description: str
    framework: str
    hyperscalers: list[str] = []
    author: str = ""
    downloads: int = 0
    tags: list[str] = []


def _hub_url(settings: Settings) -> str:
    if settings.matrix_hub_url is None:
        raise ApiError(
            503,
            "marketplace_not_configured",
            "No MatrixHub is connected to this server (set AG_MATRIX_HUB_URL).",
        )
    return str(settings.matrix_hub_url).rstrip("/")


async def _hub_get(settings: Settings, path: str, params: dict[str, str] | None = None) -> Any:  # noqa: ANN401
    key = f"{path}?{sorted((params or {}).items())}"
    hit = _cache.get(key)
    if hit is not None and time.monotonic() - hit[0] <= _CACHE_TTL_SECONDS:
        return hit[1]
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            reply = await client.get(f"{_hub_url(settings)}{path}", params=params)
    except httpx.HTTPError as exc:
        raise ApiError(502, "marketplace_unreachable", "MatrixHub could not be reached.") from exc
    if reply.status_code == 404:
        raise ApiError(404, "marketplace_agent_not_found", "That catalogue entry does not exist.")
    if reply.status_code >= 400:
        raise ApiError(502, "marketplace_failed", f"MatrixHub answered HTTP {reply.status_code}.")
    try:
        payload = reply.json()
    except ValueError as exc:
        raise ApiError(
            502, "marketplace_failed", "MatrixHub returned an unreadable answer."
        ) from exc
    _cache[key] = (time.monotonic(), payload)
    return payload


@router.get("/agents", response_model=list[MarketplaceAgent])
async def list_marketplace_agents(
    _: Annotated[User, Depends(get_current_user)],
    settings: Annotated[Settings, Depends(get_settings)],
    framework: Annotated[str | None, Query(max_length=32)] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
) -> list[MarketplaceAgent]:
    params = {k: v for k, v in (("framework", framework), ("q", q)) if v}
    payload = await _hub_get(settings, "/agents", params)
    try:
        return [MarketplaceAgent(**item) for item in payload]
    except (TypeError, ValidationError) as exc:
        raise ApiError(
            502, "marketplace_failed", "MatrixHub returned an unexpected catalogue."
        ) from exc


@router.get("/agents/{agent_id}", response_model=MarketplaceAgent)
async def get_marketplace_agent(
    agent_id: str,
    _: Annotated[User, Depends(get_current_user)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> MarketplaceAgent:
    payload = await _hub_get(settings, f"/agents/{agent_id}")
    try:
        return MarketplaceAgent(**payload)
    except (TypeError, ValidationError) as exc:
        raise ApiError(
            502, "marketplace_failed", "MatrixHub returned an unexpected entry."
        ) from exc
