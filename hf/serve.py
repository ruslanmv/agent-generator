"""Start the real platform with an authenticated owner-only preview on Spaces."""
from __future__ import annotations

import asyncio
import html
import logging
import os
import re
from urllib.parse import urlsplit

import uvicorn
from cryptography.fernet import Fernet
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse
from sqlalchemy import select
from pydantic import ValidationError

from app.db.migrate import upgrade_async
from app.db.models.user import User
from app.db.session import dispose_engine, get_sessionmaker
from app.security.passwords import MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, hash_password
from app.settings import get_settings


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
    problems = settings.production_problems()
    if problems:
        raise PreviewConfigurationError(" ".join(problems))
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
    try:
        Fernet((settings.secrets_key or "").encode("ascii"))
    except (ValueError, UnicodeError):
        raise PreviewConfigurationError("AG_SECRETS_KEY must be a valid Fernet key.") from None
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
            '<p>In the Space Settings, configure the secrets AG_JWT_SECRET, AG_SECRETS_KEY, '
            'AG_HF_ADMIN_EMAIL and AG_HF_ADMIN_PASSWORD. Set AG_PUBLIC_URL if automatic '
            'Space URL discovery is unavailable.</p>'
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


async def hf_frame_entry(request: Request, call_next):
    path = request.url.path.rstrip("/")
    # The base API allows first-user signup even when signup is disabled.
    # Never permit that fallback or owner deletion in this hosted preview.
    if request.method == "POST" and path == "/api/v1/auth/register":
        return JSONResponse({"error": {"code": "signup_disabled", "message": "Owner-only preview.", "request_id": None}}, status_code=403)
    if request.method == "DELETE" and path == "/api/v1/account":
        return JSONResponse({"error": {"code": "owner_required", "message": "The owner account is required for this preview.", "request_id": None}}, status_code=403)
    # Keep authenticated SPA unframed. A static entry link in the Hub iframe
    # avoids third-party session-cookie failures without weakening clickjacking protection.
    if (request.method == "GET" and request.url.path == "/"
            and request.headers.get("sec-fetch-dest") == "iframe"):
        public_url = get_settings().public_url.rstrip("/")
        parts = urlsplit(public_url)
        if parts.scheme != "https" or not parts.netloc:
            return HTMLResponse("Invalid public URL", status_code=503)
        url = html.escape(public_url, quote=True)
        return HTMLResponse(
            f'<!doctype html><html lang="en"><meta charset="utf-8">'
            f'<title>Agent Generator</title><h1>Agent Generator</h1>'
            f'<p>Open the application in a new tab to sign in securely.</p>'
            f'<p><a href="{url}" target="_blank" rel="noopener noreferrer">Open Agent Generator</a></p></html>',
            headers={"Content-Security-Policy": "default-src 'none'; frame-ancestors https://huggingface.co",
                     "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
        )
    return await call_next(request)


def main() -> None:
    configure_space_url()
    try:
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
