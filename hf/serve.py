"""Start the real platform with an authenticated owner-only preview on Spaces."""
from __future__ import annotations

import asyncio
import html
import os
import re
from urllib.parse import urlsplit

import uvicorn
from cryptography.fernet import Fernet
from fastapi import Request
from fastapi.responses import HTMLResponse, JSONResponse
from sqlalchemy import select

from app.db.migrate import upgrade_async
from app.db.models.user import User
from app.db.session import dispose_engine, get_sessionmaker
from app.main import app
from app.security.passwords import MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, hash_password
from app.settings import get_settings


async def bootstrap() -> None:
    settings = get_settings()
    if (
        settings.env != "prod"
        or settings.auth_mode != "password"
        or settings.allow_signup
        or settings.private_model_urls_allowed
        or settings.allow_private_tool_urls
        or settings.secrets_backend != "db"
    ):
        raise RuntimeError("HF preview requires prod/password mode, signup and private URLs disabled, and encrypted DB secrets.")
    problems = settings.production_problems()
    if problems:
        raise RuntimeError("Invalid HF configuration: " + " ".join(problems))
    # Fail before listening if the key cannot encrypt credentials.
    Fernet((settings.secrets_key or "").encode("ascii"))
    email = os.environ.pop("AG_HF_ADMIN_EMAIL", "").strip().lower()
    password = os.environ.pop("AG_HF_ADMIN_PASSWORD", "")
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email) or len(email) > 64:
        raise RuntimeError("Set AG_HF_ADMIN_EMAIL to a valid owner email (max 64 characters).")
    if not MIN_PASSWORD_LENGTH <= len(password) <= MAX_PASSWORD_LENGTH:
        raise RuntimeError("Set AG_HF_ADMIN_PASSWORD to a strong password of 10–256 characters.")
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


@app.middleware("http")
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


if __name__ == "__main__":
    asyncio.run(bootstrap())
    uvicorn.run(app, host="0.0.0.0", port=7860)
