"""Sessions and sign-in.

``GET /api/v1/auth/session`` tells the web app how sign-in works on this server and
who (if anyone) is signed in. Depending on ``AG_AUTH_MODE``:

* ``local``    — no sign-in; every request is the single built-in user.
* ``password`` — ``/register``, ``/login``.
* ``github``   — ``/github/login`` → GitHub → ``/github/callback``.

"Continue with Hugging Face" (``/huggingface/login`` → Hugging Face →
``/huggingface/callback``) is offered beside either sign-in mode when
``AG_HF_OAUTH_CLIENT_ID`` is set. It creates ordinary ``user`` accounts.

Web sessions use HttpOnly cookies; native shells and scripts use the bearer tokens
returned by ``/login`` and ``/refresh``.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.providers import MAX_CONNECTIONS
from app.db.models.platform import RevokedToken
from app.db.models.user import User
from app.db.session import get_session
from app.errors import ApiError
from app.security import hf_oauth, oauth
from app.security.deps import (
    REFRESH_COOKIE_NAME,
    SESSION_COOKIE_NAME,
    extract_token,
    get_current_user,
    get_optional_user,
    get_or_create_user,
    is_first_user,
)
from app.security.jwt import TokenError, decode_token, issue_token
from app.security.passwords import (
    MAX_PASSWORD_LENGTH,
    MIN_PASSWORD_LENGTH,
    hash_password,
    needs_rehash,
    verify_password,
)
from app.security.ratelimit import client_ip, limiter
from app.services import analytics, hf_models
from app.settings import Settings, get_settings

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])
#: The pre-1.0 GitHub callback path, kept so existing OAuth apps keep working.
legacy_router = APIRouter(prefix="/api/auth", include_in_schema=False)

DEFAULT_GITHUB_SCOPES = ["read:user", "user:email"]
_EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{2,}$")
_REFRESH_PATH = "/api/v1/auth"


class UserOut(BaseModel):
    id: str
    provider: str
    username: str
    email: str | None
    avatar_url: str | None
    role: str

    @classmethod
    def of(cls, user: User) -> UserOut:
        return cls(
            id=user.id,
            provider=user.provider,
            username=user.username,
            email=user.email,
            avatar_url=user.avatar_url,
            role=user.role,
        )


class SessionOut(BaseModel):
    auth_mode: str
    authenticated: bool
    user: UserOut | None
    signup_allowed: bool
    github_enabled: bool
    huggingface_enabled: bool


class RegisterIn(BaseModel):
    email: str = Field(max_length=320)
    password: str = Field(min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH)
    name: str | None = Field(default=None, max_length=80)


class LoginIn(BaseModel):
    email: str = Field(max_length=320)
    password: str = Field(max_length=MAX_PASSWORD_LENGTH)


class RefreshIn(BaseModel):
    refresh_token: str | None = None


class TokenPair(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"  # noqa: S105 — OAuth2 token type identifier
    user: UserOut


class StatusOut(BaseModel):
    status: str = "ok"


def _secure_cookies(settings: Settings) -> bool:
    return settings.env == "prod" or settings.public_url.startswith("https://")


def _issue_pair(user: User) -> tuple[str, str]:
    access = issue_token(
        subject=user.id, role=user.role, typ="access", token_version=user.token_version
    )
    refresh = issue_token(
        subject=user.id, role=user.role, typ="refresh", token_version=user.token_version
    )
    return access, refresh


def _set_cookies(response: Response, access: str, refresh: str, settings: Settings) -> None:
    secure = _secure_cookies(settings)
    response.set_cookie(
        SESSION_COOKIE_NAME,
        access,
        max_age=settings.jwt_access_ttl_seconds,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
    )
    response.set_cookie(
        REFRESH_COOKIE_NAME,
        refresh,
        max_age=settings.jwt_refresh_ttl_seconds,
        httponly=True,
        secure=secure,
        samesite="lax",
        path=_REFRESH_PATH,
    )


def _clear_cookies(response: Response) -> None:
    response.delete_cookie(SESSION_COOKIE_NAME, path="/")
    response.delete_cookie(REFRESH_COOKIE_NAME, path=_REFRESH_PATH)


async def _revoke(session: AsyncSession, payload: dict[str, Any]) -> None:
    jti, exp = payload.get("jti"), payload.get("exp")
    if not jti or not exp:
        return
    if await session.get(RevokedToken, jti) is None:
        expires = datetime.fromtimestamp(int(exp), tz=UTC).replace(tzinfo=None)
        session.add(RevokedToken(jti=str(jti), expires_at=expires))


def _require_password_mode(settings: Settings) -> None:
    if settings.auth_mode != "password":
        raise ApiError(
            409,
            "auth_mode_mismatch",
            f"Email sign-in is not enabled on this server (sign-in mode: {settings.auth_mode}).",
        )


def _safe_next(target: str) -> str:
    """Same-origin paths only ("//host" would be a protocol-relative redirect)."""
    if not target.startswith("/") or target.startswith("//") or "\\" in target:
        return "/"
    return target


def _normalise_email(email: str) -> str:
    value = email.strip().lower()
    if not _EMAIL_RE.match(value):
        raise ApiError(422, "email_invalid", "Enter a valid email address.")
    return value


@router.get("/session", response_model=SessionOut)
async def get_session_info(
    user: Annotated[User | None, Depends(get_optional_user)],
    session: Annotated[AsyncSession, Depends(get_session)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> SessionOut:
    signup = settings.auth_mode == "password" and (
        settings.allow_signup or await is_first_user(session)
    )
    return SessionOut(
        auth_mode=settings.auth_mode,
        authenticated=user is not None,
        user=UserOut.of(user) if user else None,
        signup_allowed=signup,
        github_enabled=settings.auth_mode == "github" and bool(settings.github_client_id),
        huggingface_enabled=settings.huggingface_signin_enabled,
    )


@router.post("/register", response_model=TokenPair, status_code=201)
async def register(
    body: RegisterIn,
    request: Request,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_session)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> TokenPair:
    _require_password_mode(settings)
    limiter.check(f"auth:{client_ip(request)}", settings.rate_limit_auth_per_minute)
    first = await is_first_user(session)
    if not (settings.allow_signup or first):
        raise ApiError(
            403, "signup_disabled", "New accounts are not being accepted on this server."
        )
    email = _normalise_email(body.email)
    existing = (
        await session.execute(
            select(User.id).where(User.provider == "password", User.provider_user_id == email)
        )
    ).first()
    if existing is not None:
        raise ApiError(
            409, "account_exists", "An account with this email already exists. Sign in instead."
        )
    user = User(
        provider="password",
        provider_user_id=email,
        username=(body.name or email.split("@")[0]).strip()[:128] or email,
        email=email,
        avatar_url=None,
        role="admin" if first or settings.admin_email == email else "user",
        password_hash=hash_password(body.password),
    )
    session.add(user)
    await session.flush()
    analytics.record(session, "account_created", user.id, {"auth": "password"})
    access, refresh = _issue_pair(user)
    _set_cookies(response, access, refresh, settings)
    request.state.user_id, request.state.username = user.id, user.username
    return TokenPair(access_token=access, refresh_token=refresh, user=UserOut.of(user))


@router.post("/login", response_model=TokenPair)
async def login(
    body: LoginIn,
    request: Request,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_session)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> TokenPair:
    _require_password_mode(settings)
    email = body.email.strip().lower()
    limiter.check(f"auth:{client_ip(request)}", settings.rate_limit_auth_per_minute)
    limiter.check(f"auth-account:{email}", settings.rate_limit_auth_per_minute)
    user = (
        await session.execute(
            select(User).where(User.provider == "password", User.provider_user_id == email)
        )
    ).scalar_one_or_none()
    valid = verify_password(body.password, user.password_hash if user else None)
    if user is None or not valid or user.disabled:
        # One message for every failure, so accounts cannot be enumerated.
        raise ApiError(401, "invalid_credentials", "The email or password is not correct.")
    if user.password_hash and needs_rehash(user.password_hash):
        user.password_hash = hash_password(body.password)
    access, refresh = _issue_pair(user)
    _set_cookies(response, access, refresh, settings)
    request.state.user_id, request.state.username = user.id, user.username
    return TokenPair(access_token=access, refresh_token=refresh, user=UserOut.of(user))


@router.post("/refresh", response_model=TokenPair)
async def refresh(
    request: Request,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_session)],
    settings: Annotated[Settings, Depends(get_settings)],
    body: RefreshIn | None = None,
) -> TokenPair:
    token = (body.refresh_token if body else None) or request.cookies.get(REFRESH_COOKIE_NAME)
    if not token:
        raise ApiError(401, "authentication_required", "Sign in to continue.")
    try:
        payload = decode_token(token, expected_typ="refresh")
    except TokenError as exc:
        raise ApiError(
            401, "authentication_required", "Your session has expired. Sign in again."
        ) from exc
    jti = payload.get("jti")
    if jti and await session.get(RevokedToken, jti) is not None:
        raise ApiError(401, "authentication_required", "Your session was signed out.")
    user = await session.get(User, payload["sub"])
    if user is None or user.disabled or int(payload.get("tv", 0)) != user.token_version:
        raise ApiError(401, "authentication_required", "Your session was signed out.")
    await _revoke(session, payload)  # refresh tokens are single-use
    access, new_refresh = _issue_pair(user)
    _set_cookies(response, access, new_refresh, settings)
    return TokenPair(access_token=access, refresh_token=new_refresh, user=UserOut.of(user))


@router.post("/logout", response_model=StatusOut)
async def logout(
    request: Request,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> StatusOut:
    for token, typ in (
        (extract_token(request), "access"),
        (request.cookies.get(REFRESH_COOKIE_NAME), "refresh"),
    ):
        if not token:
            continue
        try:
            await _revoke(session, decode_token(token, expected_typ=typ))  # type: ignore[arg-type]
        except TokenError:
            continue
    _clear_cookies(response)
    return StatusOut()


@router.post("/logout-all", response_model=StatusOut)
async def logout_everywhere(
    response: Response,
    user: Annotated[User, Depends(get_current_user)],
) -> StatusOut:
    """Invalidate every session of this account, on every device."""
    user.token_version += 1
    _clear_cookies(response)
    return StatusOut()


@router.get("/me", response_model=UserOut)
async def me(user: Annotated[User, Depends(get_current_user)]) -> UserOut:
    return UserOut.of(user)


# ── GitHub OAuth ─────────────────────────────────────────────────────


def _callback_url(settings: Settings) -> str:
    return f"{settings.public_url.rstrip('/')}/api/auth/github/callback"


async def _github_login(next: str, settings: Settings) -> RedirectResponse:
    if settings.auth_mode != "github" or not settings.github_client_id:
        raise ApiError(
            503, "github_not_configured", "GitHub sign-in is not configured on this server."
        )
    state = oauth.sign_state({"next": next})
    url = oauth.authorize_url(
        state=state, redirect_uri=_callback_url(settings), scopes=DEFAULT_GITHUB_SCOPES
    )
    return RedirectResponse(url=url, status_code=302)


async def _github_callback(
    code: str, state: str, session: AsyncSession, settings: Settings
) -> RedirectResponse:
    if settings.auth_mode != "github":
        raise ApiError(
            503, "github_not_configured", "GitHub sign-in is not configured on this server."
        )
    try:
        bounce = oauth.verify_state(state)
    except oauth.OAuthError as exc:
        raise ApiError(400, "oauth_state_invalid", "The sign-in link expired. Try again.") from exc
    try:
        access = await oauth.exchange_code(code, redirect_uri=_callback_url(settings))
        profile = await oauth.fetch_profile(access)
    except oauth.OAuthError as exc:
        raise ApiError(502, "oauth_failed", "GitHub sign-in failed. Try again.") from exc
    user = await get_or_create_user(
        session=session,
        provider="github",
        provider_user_id=profile.id,
        username=profile.username,
        email=profile.email,
        avatar_url=profile.avatar_url,
        admin_email=settings.admin_email,
    )
    if user.disabled:
        raise ApiError(403, "account_disabled", "This account is disabled.")
    target = _safe_next(str(bounce.get("next", "/") or "/"))
    response = RedirectResponse(url=f"{settings.public_url.rstrip('/')}{target}", status_code=302)
    access_token, refresh_token = _issue_pair(user)
    _set_cookies(response, access_token, refresh_token, settings)
    return response


@router.get("/github/login", include_in_schema=False)
@legacy_router.get("/github/login")
async def github_login(
    settings: Annotated[Settings, Depends(get_settings)],
    next: Annotated[str, Query(description="Path to return to after sign-in.")] = "/",
) -> RedirectResponse:
    return await _github_login(next, settings)


@router.get("/github/callback", include_in_schema=False)
@legacy_router.get("/github/callback")
async def github_callback(
    code: Annotated[str, Query()],
    state: Annotated[str, Query()],
    session: Annotated[AsyncSession, Depends(get_session)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> RedirectResponse:
    return await _github_callback(code, state, session, settings)


# ── Hugging Face (OpenID Connect + PKCE) ─────────────────────────────

HF_FLOW_COOKIE = "ag_hf_oauth"
_HF_PATH = "/api/v1/auth/huggingface"


def _hf_callback_url(settings: Settings) -> str:
    return f"{settings.public_url.rstrip('/')}{_HF_PATH}/callback"


def _hf_failure(settings: Settings, code: str) -> RedirectResponse:
    """Back to the sign-in page, which explains ``code``; the flow cookie is dropped."""
    response = RedirectResponse(
        url=f"{settings.public_url.rstrip('/')}/?auth_error={code}", status_code=302
    )
    response.delete_cookie(HF_FLOW_COOKIE, path=_HF_PATH)
    return response


@router.get("/huggingface/login", include_in_schema=False)
async def huggingface_login(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
    next: Annotated[str, Query(max_length=2048, description="Path to return to.")] = "/",
) -> RedirectResponse:
    if not settings.huggingface_signin_enabled:
        raise ApiError(
            503,
            "huggingface_not_configured",
            "Hugging Face sign-in is not configured on this server.",
        )
    limiter.check(f"auth:{client_ip(request)}", settings.rate_limit_auth_per_minute)
    flow, cookie = hf_oauth.start_flow(_safe_next(next))
    response = RedirectResponse(
        url=hf_oauth.authorize_url(settings, flow, _hf_callback_url(settings)), status_code=302
    )
    response.set_cookie(
        HF_FLOW_COOKIE,
        cookie,
        max_age=hf_oauth.FLOW_MAX_AGE_SECONDS,
        httponly=True,
        secure=_secure_cookies(settings),
        # Lax: sent on Hugging Face's top-level redirect back to the callback.
        samesite="lax",
        path=_HF_PATH,
    )
    return response


@router.get("/huggingface/callback", include_in_schema=False)
async def huggingface_callback(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
    settings: Annotated[Settings, Depends(get_settings)],
    code: Annotated[str | None, Query(max_length=2048)] = None,
    state: Annotated[str | None, Query(max_length=512)] = None,
    error: Annotated[str | None, Query(max_length=256)] = None,
) -> RedirectResponse:
    if not settings.huggingface_signin_enabled:
        return _hf_failure(settings, "huggingface_not_configured")
    cookie = request.cookies.get(HF_FLOW_COOKIE)
    try:
        flow = hf_oauth.read_flow(cookie) if cookie else None
    except hf_oauth.HuggingFaceOAuthError:
        flow = None
    if flow is not None and flow.purpose == hf_oauth.MODELS:
        return await _hf_models_callback(request, session, settings, flow, code, state, error)
    if error:
        return _hf_failure(
            settings, "huggingface_cancelled" if error == "access_denied" else "huggingface_failed"
        )
    if flow is None or not code or not hf_oauth.state_matches(flow, state):
        return _hf_failure(settings, "signin_expired")
    try:
        token = await hf_oauth.exchange_code(settings, code, flow, _hf_callback_url(settings))
        profile = await hf_oauth.fetch_profile(settings, token)
    except hf_oauth.HuggingFaceOAuthError:
        return _hf_failure(settings, "huggingface_failed")
    known = (
        await session.execute(
            select(User.id).where(
                User.provider == "huggingface", User.provider_user_id == profile.id
            )
        )
    ).first()
    if known is None and not settings.hf_oauth_allow_signup:
        return _hf_failure(settings, "signup_disabled")
    user = await get_or_create_user(
        session=session,
        provider="huggingface",
        provider_user_id=profile.id,
        username=profile.username,
        email=None,  # the email scope is never requested
        avatar_url=profile.avatar_url,
        admin_email=settings.admin_email,
    )
    if user.disabled:
        return _hf_failure(settings, "account_disabled")
    if known is None:
        analytics.record(session, "account_created", user.id, {"auth": "huggingface"})
    response = RedirectResponse(
        url=f"{settings.public_url.rstrip('/')}{_safe_next(flow.next)}", status_code=302
    )
    response.delete_cookie(HF_FLOW_COOKIE, path=_HF_PATH)
    access, refresh_token = _issue_pair(user)
    _set_cookies(response, access, refresh_token, settings)
    request.state.user_id, request.state.username = user.id, user.username
    return response


# ── Hugging Face models (Inference Providers, optional) ─────────────────

_MODELS_PAGE = "/settings/models"


def _hf_models_result(settings: Settings, outcome: str) -> RedirectResponse:
    """Back to Settings → Models, which explains ``outcome``; the flow cookie is dropped."""
    key = "hf" if outcome == "connected" else "hf_error"
    response = RedirectResponse(
        url=f"{settings.public_url.rstrip('/')}{_MODELS_PAGE}?{key}={outcome}", status_code=302
    )
    response.delete_cookie(HF_FLOW_COOKIE, path=_HF_PATH)
    return response


@router.get("/huggingface/models/connect", include_in_schema=False)
async def huggingface_models_connect(
    request: Request,
    user: Annotated[User, Depends(get_current_user)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> RedirectResponse:
    """Ask Hugging Face for ``inference-api`` on behalf of the signed-in user.

    A separate consent from sign-in. The token becomes the user's own model connection;
    usage is billed to their Hugging Face account.
    """
    if not settings.huggingface_models_enabled:
        raise ApiError(
            404,
            "huggingface_models_unavailable",
            "Hugging Face models are not offered on this server.",
        )
    limiter.check(f"auth:{client_ip(request)}", settings.rate_limit_auth_per_minute)
    flow, cookie = hf_oauth.start_flow(_MODELS_PAGE, purpose=hf_oauth.MODELS, user_id=user.id)
    response = RedirectResponse(
        url=hf_oauth.authorize_url(settings, flow, _hf_callback_url(settings)), status_code=302
    )
    response.set_cookie(
        HF_FLOW_COOKIE,
        cookie,
        max_age=hf_oauth.FLOW_MAX_AGE_SECONDS,
        httponly=True,
        secure=_secure_cookies(settings),
        samesite="lax",
        path=_HF_PATH,
    )
    return response


async def _hf_models_callback(
    request: Request,
    session: AsyncSession,
    settings: Settings,
    flow: hf_oauth.Flow,
    code: str | None,
    state: str | None,
    error: str | None,
) -> RedirectResponse:
    """Finish "Connect Hugging Face models": only into the account that started it."""
    if not settings.huggingface_models_enabled:
        return _hf_models_result(settings, "unavailable")
    if error:
        return _hf_models_result(settings, "cancelled" if error == "access_denied" else "failed")
    if not code or not hf_oauth.state_matches(flow, state):
        return _hf_models_result(settings, "expired")
    user = await get_optional_user(request, session)
    if user is None or user.disabled or user.id != flow.user_id:
        return _hf_models_result(settings, "expired")
    try:
        grant = await hf_oauth.exchange_code_grant(settings, code, flow, _hf_callback_url(settings))
        if grant.scopes is not None and hf_oauth.INFERENCE_SCOPE not in grant.scopes:
            return _hf_models_result(settings, "scope")
        profile = await hf_oauth.fetch_profile(settings, grant.access_token)
    except hf_oauth.HuggingFaceOAuthError:
        return _hf_models_result(settings, "failed")
    try:
        _, created = await hf_models.save_connection(
            session,
            user_id=user.id,
            token=grant.access_token,
            username=profile.username,
            settings=settings,
            limit=MAX_CONNECTIONS,
        )
    except hf_models.ConnectionLimitReached:
        return _hf_models_result(settings, "limit")
    if created:
        analytics.record(session, "connection_created", user.id, {"kind": hf_models.KIND})
    request.state.user_id, request.state.username = user.id, user.username
    return _hf_models_result(settings, "connected")
