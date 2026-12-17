"""Pluggable secrets backends.

Agent tool credentials and model API keys are stored through a ``SecretsBackend``;
values are write-only from the API's point of view (they can be set, replaced and
deleted, never read back).

- ``db`` (default) — encrypted with ``AG_SECRETS_KEY`` in the application database.
- ``vault`` — HashiCorp Vault KV v2.
- ``memory`` — process-local, lost on restart. Tests only.
"""

from app.secrets.base import SecretRecord, SecretsBackend
from app.secrets.factory import delete_scope, get_secrets_backend, provider_scope

__all__ = [
    "SecretRecord",
    "SecretsBackend",
    "delete_scope",
    "get_secrets_backend",
    "provider_scope",
]
