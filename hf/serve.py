"""Start the real platform on a Hugging Face Space.

Anyone with a Hugging Face account signs in with "Continue with Hugging Face" and gets
the full Studio in a private workspace of their own. The owner configured by
``AG_HF_ADMIN_EMAIL`` and ``AG_HF_ADMIN_PASSWORD`` is the only administrator.
Per-person limits are set in hf/Dockerfile; a Space variable with the same name
replaces any of them.
"""
from __future__ import annotations

import asyncio
import logging
import json
import os
import re
import secrets
import stat
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

import uvicorn
from cryptography.fernet import Fernet
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from sqlalchemy import select
from sqlalchemy.engine import make_url
from pydantic import ValidationError

from app.db.migrate import upgrade_async
from app.db.models.user import User
from app.db.session import dispose_engine, get_sessionmaker
from app.security.passwords import MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, hash_password
from app.settings import DEFAULT_JWT_SECRET, MIN_SECRET_LENGTH, Settings, get_settings


class PreviewConfigurationError(RuntimeError):
    """Invalid operator configuration; never start the real platform."""


def configure_space_url() -> None:
    """Use trusted platform runtime metadata, never a request Host header."""
    if "AG_PUBLIC_URL" in os.environ:
        return
    hosts = os.environ.get("HF_SPACE_HOST") or os.environ.get("SPACE_HOST", "")
    for candidate in hosts.split(","):
        host = candidate.strip().lower()
        if re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,62})\.hf\.space", host):
            os.environ["AG_PUBLIC_URL"] = "https://" + host
            return


def configure_huggingface_signin() -> bool:
    """Use the Space's OAuth app (``hf_oauth: true`` in the Space metadata).

    Hugging Face injects ``OAUTH_CLIENT_ID`` and ``OPENID_PROVIDER_URL``. The token
    exchange uses PKCE only; Hugging Face documents the client secret as deprecated
    for it, so ``OAUTH_CLIENT_SECRET`` is not used. ``OAUTH_SCOPES`` lists the scopes the
    app may request (``hf_oauth_scopes`` in the metadata adds to openid and profile):
    with ``inference-api`` among them, signed-in users may "Connect Hugging Face models".
    """
    client_id = os.environ.get("OAUTH_CLIENT_ID", "").strip()
    if not client_id:
        return False
    provider = os.environ.get("OPENID_PROVIDER_URL", "https://huggingface.co").strip().rstrip("/")
    if len(client_id) > 256 or not re.fullmatch(r"https://[a-z0-9.-]+(?::[0-9]+)?", provider):
        raise PreviewConfigurationError("The Space's OAuth app configuration is not valid.")
    os.environ.setdefault("AG_HF_OAUTH_CLIENT_ID", client_id)
    os.environ.setdefault("AG_HF_OAUTH_PROVIDER_URL", provider)
    if "inference-api" in os.environ.get("OAUTH_SCOPES", "").split():
        os.environ.setdefault("AG_HF_OAUTH_INFERENCE", "true")
    return True


def load_security_file(path: Path) -> dict[str, str] | None:
    """Read only a regular, owner-private key file. Never log its contents."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, "r", encoding="utf-8") as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077:
            raise ValueError("Insecure key file")
        data = json.load(handle)
    if not isinstance(data, dict) or set(data) != {"jwt", "fernet"}:
        raise ValueError("Invalid key file")
    if not all(isinstance(value, str) for value in data.values()):
        raise ValueError("Invalid key file")
    return data


def validate_keys(keys: dict[str, str]) -> None:
    if keys["jwt"] == DEFAULT_JWT_SECRET or len(keys["jwt"]) < MIN_SECRET_LENGTH:
        raise ValueError("Invalid signing key")
    Fernet(keys["fernet"].encode("ascii"))


def configure_security_keys(settings: Settings) -> None:
    """Persist independent random keys beside fresh SQLite state.

    Explicit legacy keys are adopted, never silently replaced. Refuse to
    invent a replacement encryption key for an existing database.
    """
    if settings.jwt_algorithm != "HS256":
        raise PreviewConfigurationError("HF preview requires HS256 signing.")
    explicit_jwt = settings.jwt_secret if "jwt_secret" in settings.model_fields_set else None
    explicit_fernet = settings.secrets_key
    path = settings.data_dir / "hf-security.json"
    try:
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        keys = load_security_file(path)
        if keys is None:
            if not explicit_fernet:
                url = make_url(settings.database_url)
                db = Path(url.database or ":memory:").resolve()
                if (
                    not settings.is_sqlite
                    or not url.database
                    or url.database == ":memory:"
                    or db.parent != settings.data_dir.resolve()
                    or db.exists()
                ):
                    raise PreviewConfigurationError(
                        "Existing or external database without its encryption key. "
                        "Restore the original hf-security.json or AG_SECRETS_KEY."
                    )
            keys = {
                "jwt": explicit_jwt if explicit_jwt is not None else secrets.token_hex(32),
                "fernet": explicit_fernet or Fernet.generate_key().decode("ascii"),
            }
            validate_keys(keys)
            # Publish a fully written 0600 file atomically, without overwriting
            # another startup's keys. NamedTemporaryFile uses private permissions.
            with tempfile.NamedTemporaryFile(
                mode="w", encoding="utf-8", dir=settings.data_dir, delete=False
            ) as handle:
                temporary = Path(handle.name)
                try:
                    json.dump(keys, handle)
                    handle.flush()
                    os.fsync(handle.fileno())
                    try:
                        os.link(temporary, path)
                    except FileExistsError:
                        keys = load_security_file(path)
                        if keys is None:
                            raise ValueError("Missing security file")
                finally:
                    temporary.unlink(missing_ok=True)
        validate_keys(keys)
        if (
            (explicit_jwt is not None and explicit_jwt != keys["jwt"])
            or (explicit_fernet is not None and explicit_fernet != keys["fernet"])
        ):
            raise PreviewConfigurationError(
                "Configured keys conflict with saved keys. Restore matching keys; "
                "automatic key rotation is disabled."
            )
    except (OSError, ValueError, UnicodeError):
        # Never include raw exception details: files/settings may contain secrets.
        raise PreviewConfigurationError(
            "Cannot load or create valid private security keys in AG_DATA_DIR."
        ) from None
    os.environ["AG_JWT_SECRET"] = keys["jwt"]
    os.environ["AG_SECRETS_KEY"] = keys["fernet"]
    get_settings.cache_clear()


def validate_preview_config() -> tuple[str, str]:
    try:
        settings = get_settings()
    except ValidationError:
        # Pydantic error details may include secret values.
        raise PreviewConfigurationError("Invalid AG_ environment configuration.") from None
    if (
        settings.env != "prod"
        or settings.auth_mode != "password"
        or settings.allow_signup
        or settings.private_model_urls_allowed
        or settings.allow_private_tool_urls
        or settings.secrets_backend != "db"
    ):
        raise PreviewConfigurationError(
            "Preview requires prod/password mode, disabled signup and private URLs, "
            "and encrypted DB secrets."
        )
    try:
        parts = urlsplit(settings.public_url)
        if (
            parts.scheme != "https"
            or not parts.hostname
            or parts.username is not None
            or parts.password is not None
            or parts.query
            or parts.fragment
            or parts.path not in ("", "/")
        ):
            raise ValueError("Invalid origin")
        _ = parts.port
    except ValueError:
        raise PreviewConfigurationError("AG_PUBLIC_URL must be an HTTPS origin.") from None
    email = os.environ.get("AG_HF_ADMIN_EMAIL", "").strip().lower()
    password = os.environ.get("AG_HF_ADMIN_PASSWORD", "")
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email) or len(email) > 64:
        raise PreviewConfigurationError(
            "Set AG_HF_ADMIN_EMAIL to a valid owner email (max 64 characters)."
        )
    if not MIN_PASSWORD_LENGTH <= len(password) <= MAX_PASSWORD_LENGTH:
        raise PreviewConfigurationError(
            "Set AG_HF_ADMIN_PASSWORD to a strong password of 10–256 characters."
        )
    configure_security_keys(settings)
    problems = get_settings().production_problems()
    if problems:
        raise PreviewConfigurationError(" ".join(problems))
    return email, password


def create_setup_app() -> FastAPI:
    """A separate, inert application: no platform routes, database or workers."""
    setup = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    headers = {
        "Content-Security-Policy": "default-src 'none'; frame-ancestors https://huggingface.co",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
    }

    @setup.get("/")
    async def setup_page() -> HTMLResponse:
        return HTMLResponse(
            '<!doctype html><html lang="en"><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width, initial-scale=1">'
            '<title>Agent Generator — Setup required</title>'
            '<h1>Agent Generator — Setup required</h1>'
            '<p>The Space owner must finish secure configuration before agents can run.</p>'
            '<p>In Space Settings, configure only AG_HF_ADMIN_EMAIL and AG_HF_ADMIN_PASSWORD '
            'for a new Space. Security keys and the public URL are configured automatically.</p>'
            '<p>If setup remains blocked, the owner should check the container logs and '
            'restore existing security keys if requested.</p>'
            '<p>Restart the Space after saving settings. Do not enter credentials on this page.</p>'
            '<p><a href="https://github.com/ruslanmv/agent-generator/blob/master/hf/README.md" '
            'target="_blank" rel="noopener noreferrer">Setup instructions</a></p></html>',
            headers=headers,
        )

    @setup.get("/livez")
    async def live() -> JSONResponse:
        return JSONResponse({"status": "setup_required"}, headers=headers)

    @setup.api_route("/{path:path}", methods=["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    async def unavailable(path: str) -> JSONResponse:
        return JSONResponse(
            {"status": "not_ready", "error": {"code": "setup_required",
             "message": "The Space owner must finish configuration.", "request_id": None}},
            status_code=503, headers=headers,
        )

    return setup


async def bootstrap(email: str, password: str) -> None:
    settings = get_settings()
    # Do not keep owner credentials in the environment inherited by child processes.
    os.environ.pop("AG_HF_ADMIN_EMAIL", None)
    os.environ.pop("AG_HF_ADMIN_PASSWORD", None)
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    try:
        await upgrade_async()
        async with get_sessionmaker()() as session:
            owner = (await session.execute(select(User).where(
                User.provider == "password", User.provider_user_id == email
            ))).scalar_one_or_none()
            if owner is None:
                existing = (await session.execute(select(User.id).limit(1))).first()
                if existing:
                    raise RuntimeError("Existing database has a different owner; refusing automatic promotion.")
                session.add(User(provider="password", provider_user_id=email, email=email,
                                 username=email.split("@")[0], role="admin",
                                 password_hash=hash_password(password)))
                await session.commit()
            elif owner.role != "admin" or owner.disabled:
                raise RuntimeError("Configured owner is not an active administrator.")
            # Never reset the existing owner's password on restart.
    finally:
        await dispose_engine()


#: The entry document inside the Space page's frame. Only this document may be framed,
#: and only by huggingface.co; every other page keeps X-Frame-Options: DENY.
FRAMED_ENTRY_HEADERS = {
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors https://huggingface.co; base-uri 'none'; object-src 'none'; form-action 'none'",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
}


async def hf_frame_entry(request: Request, call_next):
    path = request.url.path.rstrip("/")
    # The base API allows first-user signup even when signup is disabled. Accounts
    # here come from Hugging Face sign-in; the owner is created from Space secrets.
    if request.method == "POST" and path == "/api/v1/auth/register":
        return JSONResponse({"error": {"code": "signup_disabled", "message": "Sign in with Hugging Face to create an account.", "request_id": None}}, status_code=403)
    # The former guest builder's address leads to the sign-in page.
    if path == "/guest" and request.method in ("GET", "HEAD"):
        return RedirectResponse("/", status_code=302)
    # In the Space page's frame the app shows only links that open the Studio in its
    # own tab: browsers do not keep the session cookies of an embedded page.
    if path == "" and request.headers.get("sec-fetch-dest") == "iframe":
        if request.method not in ("GET", "HEAD"):
            return JSONResponse({"error": {"code": "method_not_allowed", "message": "Method not allowed.", "request_id": None}}, status_code=405)
        index = Path(get_settings().spa_dir) / "index.html"
        if not index.is_file():
            return JSONResponse({"error": {"code": "frontend_unavailable", "message": "Frontend unavailable.", "request_id": None}}, status_code=503)
        return FileResponse(index, headers=FRAMED_ENTRY_HEADERS)
    return await call_next(request)


def main() -> None:
    configure_space_url()
    try:
        if not configure_huggingface_signin():
            logging.getLogger("hf.setup").warning(
                "Hugging Face sign-in is off: add 'hf_oauth: true' to the Space metadata. "
                "Only the owner can sign in until then."
            )
        email, password = validate_preview_config()
    except PreviewConfigurationError as exc:
        # Only fixed, operator-facing diagnostic text; no environment values.
        logging.getLogger("hf.setup").warning("Setup required: %s", exc)
        uvicorn.run(create_setup_app(), host="0.0.0.0", port=7860)
        return
    from app.main import app

    asyncio.run(bootstrap(email, password))
    app.middleware("http")(hf_frame_entry)
    uvicorn.run(app, host="0.0.0.0", port=7860)


if __name__ == "__main__":
    main()
