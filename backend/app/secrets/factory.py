"""Pick a secrets backend from ``AG_SECRETS_BACKEND``."""

from __future__ import annotations

from functools import lru_cache

from app.secrets.base import SecretsBackend
from app.settings import get_settings


def provider_scope(connection_id: str) -> str:
    """Secrets scope holding a model connection's API key."""
    return f"provider-{connection_id}"


@lru_cache(maxsize=1)
def get_secrets_backend() -> SecretsBackend:
    settings = get_settings()
    if settings.secrets_backend == "vault":
        from app.secrets.vault import VaultSecretsBackend

        return VaultSecretsBackend()
    if settings.secrets_backend == "memory":
        from app.secrets.memory import MemorySecretsBackend

        return MemorySecretsBackend()
    from app.secrets.db import DbSecretsBackend

    return DbSecretsBackend()


async def delete_scope(scope: str) -> None:
    """Remove every secret in ``scope`` (agent or connection deleted)."""
    backend = get_secrets_backend()
    for record in await backend.list(scope):
        await backend.delete(scope, record.key)
