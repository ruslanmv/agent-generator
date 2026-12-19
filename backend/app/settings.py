"""Runtime configuration via pydantic-settings.

All settings come from environment variables prefixed ``AG_`` (12-factor). A ``.env``
file in the working directory is loaded automatically.

Development works with zero configuration. Production (``AG_ENV=prod``) refuses to
start with insecure settings — see :meth:`Settings.production_problems`.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import AnyHttpUrl, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_JWT_SECRET = "change-me-or-the-app-will-yell-at-you"  # noqa: S105 — sentinel, rejected in prod
MIN_SECRET_LENGTH = 32


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="AG_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    # ── identity ────────────────────────────────────────────────────────
    env: Literal["dev", "test", "staging", "prod"] = "dev"
    service_name: str = "agent-generator"
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"

    # ── network ─────────────────────────────────────────────────────────
    host: str = "127.0.0.1"
    port: int = 8000
    #: Browser origins allowed to call the API with credentials. Never ``*``.
    cors_origins: list[str] = Field(
        default_factory=lambda: [
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "tauri://localhost",
            "https://tauri.localhost",
            "capacitor://localhost",
            "http://localhost",
        ]
    )
    #: Honour ``X-Forwarded-For`` (set only behind a trusted reverse proxy).
    trust_proxy: bool = False
    #: How many trusted proxies append to ``X-Forwarded-For``. The client address is the
    #: entry this many places from the right: entries further left are client-supplied.
    trust_proxy_hops: int = Field(default=1, ge=1, le=10)
    #: Directory with the built web app (``frontend/dist``). Served at ``/`` when set.
    spa_dir: Path | None = None

    # ── storage ─────────────────────────────────────────────────────────
    database_url: str = "sqlite+aiosqlite:///./agent_generator.db"
    #: Apply database migrations when the service starts.
    auto_migrate: bool = True
    #: Local state that is not in the database (generated dev keys).
    data_dir: Path = Path("./data")

    # ── authentication ──────────────────────────────────────────────────
    #: ``local``  — one built-in user, no sign-in. For a private machine only.
    #: ``password`` — email + password accounts.
    #: ``github`` — GitHub OAuth.
    auth_mode: Literal["local", "password", "github"] = "local"
    allow_signup: bool = True
    jwt_secret: str = DEFAULT_JWT_SECRET
    jwt_algorithm: Literal["HS256", "RS256"] = "HS256"
    jwt_access_ttl_seconds: int = 60 * 60
    jwt_refresh_ttl_seconds: int = 60 * 60 * 24 * 30
    cookie_secret: str | None = None
    github_client_id: str | None = None
    github_client_secret: str | None = None
    #: Sign in with Hugging Face (OpenID Connect with PKCE), offered beside email or GitHub
    #: sign-in when a client ID is set. On a Hugging Face Space, ``hf_oauth: true`` in the
    #: Space metadata provides the client; ``hf/serve.py`` maps it to these settings.
    hf_oauth_client_id: str | None = None
    #: Optional. Sent with the token exchange when set; PKCE is always used.
    hf_oauth_client_secret: str | None = None
    hf_oauth_provider_url: str = "https://huggingface.co"
    #: New accounts from Hugging Face sign-in. ``false``: only existing accounts may sign
    #: in. (``allow_signup`` governs email registration only.)
    hf_oauth_allow_signup: bool = True
    #: The OAuth app may also grant ``inference-api`` (on a Space: ``hf_oauth_scopes``
    #: lists it; ``hf/serve.py`` maps it here). Then a signed-in user can choose
    #: "Connect Hugging Face models": a separate consent whose token becomes that user's
    #: model connection to Inference Providers, billed to their Hugging Face account.
    #: Sign-in itself still asks only for ``openid profile``.
    hf_oauth_inference: bool = False
    #: Hugging Face Inference Providers (OpenAI-compatible router).
    hf_inference_base_url: str = "https://router.huggingface.co/v1"
    #: Recommended models, listed first when the router offers them (checked against the
    #: live catalogue on 2026-12-19: all live, with tool calling at most providers).
    hf_inference_models: list[str] = Field(
        default_factory=lambda: [
            "openai/gpt-oss-120b",
            "deepseek-ai/DeepSeek-V4.1-Flash-1214",
            "zai-org/GLM-5.3-Flash",
            "Qwen/Qwen4-35B-A3B",
            "openai/gpt-oss-20b",
        ]
    )
    #: Public URL of the web app (OAuth redirect and post-login bounce).
    public_url: str = "http://localhost:5173"
    admin_email: str | None = None

    # ── secrets ─────────────────────────────────────────────────────────
    #: ``db`` — encrypted in the database (default). ``vault`` — HashiCorp Vault.
    #: ``memory`` — lost on restart; tests only.
    secrets_backend: Literal["db", "memory", "vault"] = "db"
    #: Fernet key (``python -c "from cryptography.fernet import Fernet;
    #: print(Fernet.generate_key().decode())"``). Required in production.
    secrets_key: str | None = None
    vault_addr: AnyHttpUrl | None = None
    vault_token: str | None = None
    vault_namespace: str | None = None

    # ── model providers ─────────────────────────────────────────────────
    #: Optional operator-provided model endpoint offered to every user as "Managed".
    managed_llm_base_url: str | None = None
    managed_llm_api_key: str | None = None
    managed_llm_models: list[str] = Field(default_factory=list)
    managed_llm_name: str = "Managed models"
    #: Allow connections to private/loopback model endpoints (Ollama on localhost).
    #: Default: allowed in ``local`` auth mode, refused otherwise.
    allow_private_model_urls: bool | None = None
    #: Allow agent network tools to reach private addresses. Keep off on shared hosts.
    allow_private_tool_urls: bool = False
    model_request_timeout_seconds: int = 120

    # ── execution ───────────────────────────────────────────────────────
    #: ``embedded`` — the API process supervises worker subprocesses.
    #: ``external`` — run ``python -m app.worker`` separately. ``off`` — no execution.
    worker_mode: Literal["embedded", "external", "off"] = "embedded"
    max_concurrent_runs: int = Field(default=4, ge=1, le=64)
    max_concurrent_runs_per_user: int = Field(default=2, ge=1, le=64)
    max_queued_runs_per_user: int = Field(default=10, ge=1, le=1000)
    #: Upper bound for a run's wall-clock time, whatever the specification asks for.
    run_timeout_seconds_max: int = Field(default=900, ge=5, le=3600)
    approval_timeout_seconds: int = Field(default=900, ge=5, le=86400)
    #: Address-space limit for a worker subprocess (POSIX only). 0 disables it.
    run_memory_mb: int = Field(default=4096, ge=0)
    #: A run whose worker has not reported for this long is marked failed.
    worker_stale_seconds: int = Field(default=60, ge=5)

    # ── limits and entitlements ─────────────────────────────────────────
    max_agents_per_user: int = Field(default=50, ge=1)
    max_runs_per_day: int = Field(default=500, ge=1)
    max_upload_bytes: int = Field(default=10 * 1024 * 1024, ge=1024)
    max_knowledge_files_per_agent: int = Field(default=50, ge=1)
    max_knowledge_bytes_per_agent: int = Field(default=50 * 1024 * 1024, ge=1024)
    max_input_chars: int = Field(default=20_000, ge=100)
    rate_limit_auth_per_minute: int = Field(default=10, ge=1)
    rate_limit_runs_per_minute: int = Field(default=30, ge=1)
    rate_limit_plan_per_minute: int = Field(default=20, ge=1)
    #: Finished runs (and their events) older than this are deleted. 0 keeps them.
    retention_days: int = Field(default=90, ge=0)

    # ── Matrix ecosystem ────────────────────────────────────────────────
    matrix_hub_url: AnyHttpUrl | None = None
    ollabridge_url: AnyHttpUrl | None = None

    # ── MCP gateway (v0.3.0, M1) ────────────────────────────────────────
    #: Serve the Model Context Protocol tools at ``/mcp``. Off by default. In this
    #: release it is served only in ``local`` auth mode and only to loopback clients;
    #: any other auth mode answers 503 until OAuth (milestone M2) exists.
    #: See docs/roadmap/v0.3.0/adr/ADR-001-mcp-sdk-transport.md.
    mcp_enabled: bool = False
    #: Requests per minute for one principal at ``/mcp`` (all tools together).
    mcp_rate_limit_per_minute: int = Field(default=120, ge=1)
    #: Largest accepted ``/mcp`` request body.
    mcp_max_body_bytes: int = Field(default=256 * 1024, ge=4096, le=4 * 1024 * 1024)
    #: Upper bound for one tool call, model planning included.
    mcp_tool_timeout_seconds: int = Field(default=180, ge=5, le=900)
    #: How long a planned draft can be reviewed and approved.
    draft_ttl_seconds: int = Field(default=30 * 60, ge=60, le=24 * 60 * 60)
    #: How long an approval stays usable (never longer than its draft).
    draft_approval_ttl_seconds: int = Field(default=10 * 60, ge=30, le=60 * 60)

    # ── operations ──────────────────────────────────────────────────────
    #: When set, ``/metrics`` requires ``Authorization: Bearer <token>``.
    metrics_token: str | None = None
    #: Record anonymous product events (event name + counters, never content).
    product_analytics: bool = True
    otlp_endpoint: AnyHttpUrl | None = None
    sentry_dsn: str | None = None

    # ── derived ─────────────────────────────────────────────────────────
    @property
    def private_model_urls_allowed(self) -> bool:
        if self.allow_private_model_urls is not None:
            return self.allow_private_model_urls
        return self.auth_mode == "local"

    @property
    def is_sqlite(self) -> bool:
        return self.database_url.startswith("sqlite")

    @property
    def managed_llm_enabled(self) -> bool:
        return bool(self.managed_llm_base_url and self.managed_llm_models)

    @property
    def huggingface_signin_enabled(self) -> bool:
        """Offer "Continue with Hugging Face" (never in ``local`` mode, which has no sign-in)."""
        return self.auth_mode != "local" and bool(self.hf_oauth_client_id)

    @property
    def huggingface_models_enabled(self) -> bool:
        """Offer "Connect Hugging Face models" (the OAuth app grants ``inference-api``)."""
        return self.huggingface_signin_enabled and self.hf_oauth_inference

    def production_problems(self) -> list[str]:
        """Reasons this configuration must not serve production traffic."""
        problems: list[str] = []
        if self.jwt_secret == DEFAULT_JWT_SECRET:
            problems.append("AG_JWT_SECRET is the built-in default; set a random secret.")
        elif len(self.jwt_secret) < MIN_SECRET_LENGTH:
            problems.append(f"AG_JWT_SECRET must be at least {MIN_SECRET_LENGTH} characters.")
        if self.auth_mode == "local":
            problems.append(
                "AG_AUTH_MODE=local has no sign-in; use 'password' or 'github' in production."
            )
        if self.auth_mode == "github" and not (self.github_client_id and self.github_client_secret):
            problems.append(
                "AG_AUTH_MODE=github needs AG_GITHUB_CLIENT_ID and AG_GITHUB_CLIENT_SECRET."
            )
        if self.hf_oauth_client_id and not self.hf_oauth_provider_url.startswith("https://"):
            problems.append("AG_HF_OAUTH_PROVIDER_URL must be an https:// address.")
        if self.hf_oauth_inference and not self.hf_inference_base_url.startswith("https://"):
            problems.append("AG_HF_INFERENCE_BASE_URL must be an https:// address.")
        if self.secrets_backend == "memory":
            problems.append(
                "AG_SECRETS_BACKEND=memory loses secrets on restart; use 'db' or 'vault'."
            )
        if self.secrets_backend == "db" and not self.secrets_key:
            problems.append("AG_SECRETS_KEY is required to encrypt stored secrets.")
        if self.secrets_backend == "vault" and not (self.vault_addr and self.vault_token):
            problems.append("AG_SECRETS_BACKEND=vault needs AG_VAULT_ADDR and AG_VAULT_TOKEN.")
        if any(origin.strip() == "*" for origin in self.cors_origins):
            problems.append("AG_CORS_ORIGINS must list explicit origins, not '*'.")
        if not self.public_url.startswith("https://"):
            problems.append("AG_PUBLIC_URL must be an https:// URL (session cookies are Secure).")
        return problems


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Cached settings accessor. Use this from FastAPI dependencies."""
    return Settings()
