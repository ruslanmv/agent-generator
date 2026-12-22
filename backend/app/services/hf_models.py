"""Hugging Face Inference Providers as a model connection.

"Connect Hugging Face models" (see ``app.security.hf_oauth``) gives a signed-in user a
token with the ``inference-api`` scope. It becomes, or refreshes, that user's single
connection of kind ``huggingface`` to the router. Requests are billed to the user's
Hugging Face account; the app never presents them as free.

Anyone can also add the router by hand (Settings → Models → Hugging Face) with a token
they create; that is an ordinary ``api_key`` connection.
"""

from __future__ import annotations

from agent_generator.agent_runtime.llm import LLMError, normalize_base_url
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.platform import ProviderConnection
from app.secrets import get_secrets_backend, provider_scope
from app.services import model_gateway
from app.settings import Settings

KIND = "huggingface"


class ConnectionLimitReached(Exception):
    """The user already keeps the maximum number of connections."""


def router_url(settings: Settings) -> str:
    """The configured Inference Providers router, normalised."""
    return str(normalize_base_url(settings.hf_inference_base_url))


def is_router(base_url: str | None, settings: Settings) -> bool:
    if not base_url:
        return False
    try:
        return str(normalize_base_url(base_url)) == router_url(settings)
    except LLMError:  # an unparsable address is simply not the router
        return False


def rank_models(models: list[str], settings: Settings) -> list[str]:
    """The router's live list with the recommended models first (only those it offers)."""
    offered = set(models)
    recommended = [m for m in settings.hf_inference_models if m in offered]
    first = set(recommended)
    return recommended + [m for m in models if m not in first]


async def save_connection(
    session: AsyncSession,
    *,
    user_id: str,
    token: str,
    username: str,
    settings: Settings,
    limit: int,
) -> tuple[ProviderConnection, bool]:
    """Create or refresh the user's Hugging Face connection; True when it is new.

    The token goes to the secrets backend after the row is committed (SQLite has one
    writer). It is never logged or returned.
    """
    rows = await model_gateway.list_connection_rows(session, user_id)
    row = next((r for r in rows if r.kind == KIND), None)
    name = f"Hugging Face ({username})" if username else "Hugging Face"
    created = row is None
    if row is None:
        if len(rows) >= limit:
            raise ConnectionLimitReached
        row = ProviderConnection(
            owner_id=user_id,
            name=name[:80],
            kind=KIND,
            base_url=router_url(settings),
            default_model=settings.hf_inference_models[0] if settings.hf_inference_models else None,
            has_key=True,
        )
        session.add(row)
    else:
        row.name = name[:80]
        row.base_url = router_url(settings)
        row.has_key = True
        row.last_test = None
    await session.flush()
    await session.commit()
    await get_secrets_backend().put(provider_scope(row.id), model_gateway.API_KEY_NAME, token)
    return row, created
