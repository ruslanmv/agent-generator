"""Sign in with Hugging Face: the OpenID Connect authorization-code flow with PKCE.

1. ``GET /api/v1/auth/huggingface/login`` → 302 to Hugging Face's consent page. A signed,
   HttpOnly, ten-minute cookie binds a random ``state`` and the PKCE verifier to the
   browser that started, so a sign-in link cannot be replayed in someone else's browser.
2. ``GET /api/v1/auth/huggingface/callback`` ← Hugging Face returns ``code`` and ``state``.
3. The code is exchanged together with the verifier (and the client secret, when one is
   configured), the profile is read from the userinfo endpoint, and our own session is
   issued.

Only the openid and profile scopes are requested. The account keeps the Hugging Face
user ID, username and avatar address; the Hugging Face token is discarded.

Endpoints: https://huggingface.co/docs/hub/oauth (authorize, token, userinfo).
"""

from __future__ import annotations

import base64
import hashlib
import re
import secrets
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode

import httpx
from itsdangerous import BadSignature, URLSafeTimedSerializer

from app.settings import Settings, get_settings

SCOPES = "openid profile"
FLOW_SALT = "agent-generator:hf-oauth:flow"
FLOW_MAX_AGE_SECONDS = 600
_TIMEOUT = httpx.Timeout(10.0)
_SUB_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
_USERNAME_MAX = 128
_AVATAR_MAX = 512


class HuggingFaceOAuthError(Exception):
    """The sign-in could not complete (expired flow, refused exchange, bad profile...)."""


@dataclass(frozen=True)
class HuggingFaceProfile:
    id: str
    username: str
    avatar_url: str | None


@dataclass(frozen=True)
class Flow:
    state: str
    verifier: str
    next: str


def _serializer() -> URLSafeTimedSerializer:
    settings = get_settings()
    return URLSafeTimedSerializer(
        secret_key=settings.cookie_secret or settings.jwt_secret, salt=FLOW_SALT
    )


def _challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def start_flow(next_path: str) -> tuple[Flow, str]:
    """A new flow and its signed cookie value."""
    flow = Flow(
        state=secrets.token_urlsafe(32),
        # 64 random bytes → 86 characters, inside RFC 7636's 43 to 128.
        verifier=secrets.token_urlsafe(64),
        next=next_path,
    )
    cookie = _serializer().dumps({"s": flow.state, "v": flow.verifier, "n": flow.next})
    return flow, cookie


def read_flow(cookie: str) -> Flow:
    try:
        data = _serializer().loads(cookie, max_age=FLOW_MAX_AGE_SECONDS)
    except BadSignature as exc:  # also covers an expired signature
        raise HuggingFaceOAuthError("The sign-in link expired.") from exc
    if not isinstance(data, dict) or not all(isinstance(data.get(k), str) for k in "svn"):
        raise HuggingFaceOAuthError("The sign-in link is not valid.")
    return Flow(state=data["s"], verifier=data["v"], next=data["n"])


def state_matches(flow: Flow, state: str | None) -> bool:
    return bool(state) and secrets.compare_digest(flow.state, str(state))


def _endpoint(settings: Settings, path: str) -> str:
    return f"{settings.hf_oauth_provider_url.rstrip('/')}{path}"


def authorize_url(settings: Settings, flow: Flow, redirect_uri: str) -> str:
    query = urlencode(
        {
            "response_type": "code",
            "client_id": settings.hf_oauth_client_id or "",
            "redirect_uri": redirect_uri,
            "scope": SCOPES,
            "state": flow.state,
            "code_challenge": _challenge(flow.verifier),
            "code_challenge_method": "S256",
        }
    )
    return f"{_endpoint(settings, '/oauth/authorize')}?{query}"


async def exchange_code(settings: Settings, code: str, flow: Flow, redirect_uri: str) -> str:
    """Trade the authorization code for an access token (used once, then dropped)."""
    auth = (
        httpx.BasicAuth(settings.hf_oauth_client_id or "", settings.hf_oauth_client_secret)
        if settings.hf_oauth_client_secret
        else None
    )
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT, auth=auth) as client:
            reply = await client.post(
                _endpoint(settings, "/oauth/token"),
                data={
                    "grant_type": "authorization_code",
                    "code": code,
                    "redirect_uri": redirect_uri,
                    "client_id": settings.hf_oauth_client_id or "",
                    "code_verifier": flow.verifier,
                },
                headers={"Accept": "application/json"},
            )
    except httpx.HTTPError as exc:
        raise HuggingFaceOAuthError("Hugging Face could not be reached.") from exc
    if reply.status_code != 200:
        raise HuggingFaceOAuthError(f"Hugging Face refused the sign-in ({reply.status_code}).")
    token = _json(reply).get("access_token")
    if not isinstance(token, str) or not token:
        raise HuggingFaceOAuthError("Hugging Face returned no access token.")
    return token


async def fetch_profile(settings: Settings, access_token: str) -> HuggingFaceProfile:
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
            reply = await client.get(
                _endpoint(settings, "/oauth/userinfo"),
                headers={"Authorization": f"Bearer {access_token}", "Accept": "application/json"},
            )
    except httpx.HTTPError as exc:
        raise HuggingFaceOAuthError("Hugging Face could not be reached.") from exc
    if reply.status_code != 200:
        raise HuggingFaceOAuthError(f"Hugging Face did not return a profile ({reply.status_code}).")
    return parse_profile(_json(reply))


def parse_profile(data: dict[str, Any]) -> HuggingFaceProfile:
    sub = data.get("sub")
    if not isinstance(sub, str) or not _SUB_RE.fullmatch(sub):
        raise HuggingFaceOAuthError("Hugging Face returned a profile without a valid user ID.")
    username = ""
    for key in ("preferred_username", "name"):
        value = data.get(key)
        if isinstance(value, str) and value.strip():
            username = value.strip()[:_USERNAME_MAX]
            break
    picture = data.get("picture")
    avatar = (
        picture
        if isinstance(picture, str)
        and picture.startswith("https://")
        and len(picture) <= _AVATAR_MAX
        else None
    )
    return HuggingFaceProfile(id=sub, username=username or f"hf-{sub[:8]}", avatar_url=avatar)


def _json(reply: httpx.Response) -> dict[str, Any]:
    try:
        data = reply.json()
    except ValueError as exc:
        raise HuggingFaceOAuthError("Hugging Face returned an unreadable reply.") from exc
    if not isinstance(data, dict):
        raise HuggingFaceOAuthError("Hugging Face returned an unreadable reply.")
    return data
