"""FastAPI dependencies for the current user.

- ``get_current_user`` — required; 401 without a valid session.
- ``get_optional_user`` — ``None`` instead of 401.
- ``require_admin`` — required + role check.

Tokens are read from ``Authorization: Bearer …`` (native shells, scripts) or the
``ag_session`` HttpOnly cookie (web). In ``AG_AUTH_MODE=local`` there is no sign-in:
every request acts as the single built-in user.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.platform import RevokedToken
from app.db.models.user import User
from app.db.session import get_session
from app.errors import ApiError
from app.security.jwt import TokenError, decode_token
from app.settings import get_settings

SESSION_COOKIE_NAME = "ag_session"
REFRESH_COOKIE_NAME = "ag_refresh"
LOCAL_PROVIDER = "local"


def extract_token(request: Request) -> str | None:
    auth = request.headers.get("authorization")
    if auth and auth.lower().startswith("bearer "):
        return auth.split(" ", 1)[1].strip()
    return request.cookies.get(SESSION_COOKIE_NAME)


def _unauthenticated(message: str = "Sign in to continue.") -> ApiError:
    return ApiError(401, "authentication_required", message, headers={"WWW-Authenticate": "Bearer"})


async def get_local_user(session: AsyncSession) -> User:
    """The single user of local mode (created on first use)."""
    stmt = select(User).where(User.provider == LOCAL_PROVIDER, User.provider_user_id == "local")
    user = (await session.execute(stmt)).scalar_one_or_none()
    if user is not None:
        return user
    user = User(
        provider=LOCAL_PROVIDER,
        provider_user_id="local",
        username="You",
        email=None,
        avatar_url=None,
        role="admin",
    )
    session.add(user)
    try:
        await session.flush()
    except IntegrityError:  # another request created it first
        await session.rollback()
        user = (await session.execute(stmt)).scalar_one()
    return user


async def user_from_token(token: str, session: AsyncSession) -> User:
    try:
        payload = decode_token(token, expected_typ="access")
    except TokenError as exc:
        raise _unauthenticated("Your session has expired. Sign in again.") from exc
    jti = payload.get("jti")
    if jti and await session.get(RevokedToken, jti) is not None:
        raise _unauthenticated("Your session was signed out.")
    user = await session.get(User, payload["sub"])
    if user is None or user.disabled:
        raise _unauthenticated("This account is no longer available.")
    if int(payload.get("tv", 0)) != user.token_version:
        raise _unauthenticated("Your session was signed out.")
    return user


async def get_optional_user(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> User | None:
    token = extract_token(request)
    if token:
        try:
            return await user_from_token(token, session)
        except ApiError:
            if get_settings().auth_mode != "local":
                return None
    if get_settings().auth_mode == "local":
        return await get_local_user(session)
    return None


async def get_current_user(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> User:
    token = extract_token(request)
    if not token:
        if get_settings().auth_mode == "local":
            user = await get_local_user(session)
        else:
            raise _unauthenticated()
    else:
        user = await user_from_token(token, session)
    request.state.user_id = user.id
    request.state.username = user.username
    return user


async def require_admin(user: Annotated[User, Depends(get_current_user)]) -> User:
    if user.role != "admin":
        raise ApiError(403, "admin_required", "This needs an administrator account.")
    return user


async def is_first_user(session: AsyncSession) -> bool:
    return (await session.execute(select(User.id).limit(1))).first() is None


async def get_or_create_user(
    *,
    session: AsyncSession,
    provider: str,
    provider_user_id: str,
    username: str,
    email: str | None,
    avatar_url: str | None,
    admin_email: str | None,
) -> User:
    """Upsert helper used by the OAuth callback."""
    stmt = select(User).where(User.provider == provider, User.provider_user_id == provider_user_id)
    row = (await session.execute(stmt)).scalar_one_or_none()
    first = row is None and await is_first_user(session)
    role = "admin" if first or (admin_email and admin_email in (email, username)) else "user"
    if row is None:
        row = User(
            provider=provider,
            provider_user_id=provider_user_id,
            username=username,
            email=email,
            avatar_url=avatar_url,
            role=role,
        )
        session.add(row)
        await session.flush()
    else:
        row.username = username
        row.email = email
        row.avatar_url = avatar_url
        if role == "admin" and row.role != "admin":  # promote, never demote
            row.role = "admin"
    return row
