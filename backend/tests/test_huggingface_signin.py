"""Sign in with Hugging Face (OpenID Connect + PKCE), client addresses behind proxies,
and the last-administrator rule for account deletion.

``FakeHuggingFace`` is a TEST DOUBLE: a local HTTP server that plays Hugging Face's
token and userinfo endpoints, so the real exchange code runs against it.
"""

from __future__ import annotations

import base64
import hashlib
import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pytest
from starlette.requests import Request

from app.security import hf_oauth
from app.security.jwt import decode_token
from app.security.ratelimit import client_ip

LOGIN = "/api/v1/auth/huggingface/login"
CALLBACK = "/api/v1/auth/huggingface/callback"
CLIENT_ID = "hf-client-for-tests"


class FakeHuggingFace:
    """TEST DOUBLE for huggingface.co's /oauth/token and /oauth/userinfo."""

    def __init__(self) -> None:
        self.codes: dict[str, tuple[str, dict[str, Any]]] = {}
        self.tokens: dict[str, dict[str, Any]] = {}
        self.token_requests: list[dict[str, Any]] = []
        self.refuse_token = False
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args: Any) -> None:  # keep test output clean
                return

            def _reply(self, status: int, body: dict[str, Any]) -> None:
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                form = {k: v[0] for k, v in parse_qs(self.rfile.read(length).decode()).items()}
                fake.token_requests.append(
                    {"form": form, "authorization": self.headers.get("Authorization")}
                )
                if self.path != "/oauth/token" or fake.refuse_token:
                    self._reply(400, {"error": "invalid_grant"})
                    return
                issued = fake.codes.pop(form.get("code", ""), None)
                if issued is None:
                    self._reply(400, {"error": "invalid_grant"})
                    return
                challenge, profile = issued
                digest = hashlib.sha256(form.get("code_verifier", "").encode()).digest()
                if base64.urlsafe_b64encode(digest).rstrip(b"=").decode() != challenge:
                    self._reply(400, {"error": "invalid_grant", "detail": "PKCE mismatch"})
                    return
                token = f"hf-token-{len(fake.tokens)}"
                fake.tokens[token] = profile
                self._reply(200, {"access_token": token, "token_type": "bearer"})

            def do_GET(self) -> None:
                auth = self.headers.get("Authorization", "")
                profile = fake.tokens.get(auth.removeprefix("Bearer "))
                if self.path != "/oauth/userinfo" or profile is None:
                    self._reply(401, {"error": "invalid_token"})
                    return
                self._reply(200, profile)

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self._server.server_address[1]}"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    def issue(self, code: str, challenge: str, profile: dict[str, Any]) -> None:
        self.codes[code] = (challenge, profile)

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()


@pytest.fixture
def huggingface(set_env: Any) -> Iterator[FakeHuggingFace]:
    fake = FakeHuggingFace()
    set_env(hf_oauth_client_id=CLIENT_ID, hf_oauth_provider_url=fake.url)
    try:
        yield fake
    finally:
        fake.close()


async def _start(client: Any, next_path: str = "/") -> dict[str, str]:
    reply = await client.get(LOGIN, params={"next": next_path}, follow_redirects=False)
    assert reply.status_code == 302, reply.text
    return {k: v[0] for k, v in parse_qs(urlsplit(reply.headers["location"]).query).items()}


async def _sign_in(
    client: Any, fake: FakeHuggingFace, profile: dict[str, Any], next_path: str = "/"
) -> Any:
    query = await _start(client, next_path)
    fake.issue("code-1", query["code_challenge"], profile)
    return await client.get(
        CALLBACK, params={"code": "code-1", "state": query["state"]}, follow_redirects=False
    )


PROFILE = {
    "sub": "6512a0f1c0ffee0123456789",
    "preferred_username": "ada-builds",
    "name": "Ada",
    "picture": "https://cdn-avatars.huggingface.co/ada.png",
}


# ── configuration ────────────────────────────────────────────────────


async def test_offered_only_when_configured_and_never_without_sign_in(client, set_env):
    assert (await client.get("/api/v1/auth/session")).json()["huggingface_enabled"] is False
    refused = await client.get(LOGIN, follow_redirects=False)
    assert refused.status_code == 503
    assert refused.json()["error"]["code"] == "huggingface_not_configured"

    set_env(hf_oauth_client_id=CLIENT_ID)
    assert (await client.get("/api/v1/auth/session")).json()["huggingface_enabled"] is True

    set_env(auth_mode="local")
    assert (await client.get("/api/v1/auth/session")).json()["huggingface_enabled"] is False


def test_production_requires_an_https_provider() -> None:
    from app.settings import Settings

    problem = "AG_HF_OAUTH_PROVIDER_URL must be an https:// address."
    insecure = Settings(hf_oauth_client_id="x", hf_oauth_provider_url="http://hf.example")
    assert problem in insecure.production_problems()
    assert problem not in Settings(hf_oauth_client_id="x").production_problems()


# ── the redirect to Hugging Face ─────────────────────────────────────


async def test_login_sends_pkce_and_binds_state_to_this_browser(client, huggingface):
    reply = await client.get(LOGIN, params={"next": "/agents"}, follow_redirects=False)
    location = urlsplit(reply.headers["location"])
    query = {k: v[0] for k, v in parse_qs(location.query).items()}
    assert f"{location.scheme}://{location.netloc}{location.path}" == (
        f"{huggingface.url}/oauth/authorize"
    )
    assert query["response_type"] == "code"
    assert query["client_id"] == CLIENT_ID
    assert query["redirect_uri"] == "http://testserver/api/v1/auth/huggingface/callback"
    assert query["scope"] == "openid profile"  # no email, no repository access
    assert query["code_challenge_method"] == "S256"
    assert len(query["state"]) >= 32 and len(query["code_challenge"]) == 43

    cookie = reply.headers["set-cookie"]
    assert cookie.startswith("ag_hf_oauth=")
    lowered = cookie.lower()
    assert "httponly" in lowered and "samesite=lax" in lowered
    assert "path=/api/v1/auth/huggingface" in lowered
    # The verifier lives only in the signed cookie, never in the URL.
    flow = hf_oauth.read_flow(reply.cookies["ag_hf_oauth"])
    assert flow.verifier not in reply.headers["location"]
    assert flow.state == query["state"] and flow.next == "/agents"


async def test_login_is_rate_limited_per_client(client, huggingface, set_env):
    set_env(rate_limit_auth_per_minute="2")
    for _ in range(2):
        assert (await client.get(LOGIN, follow_redirects=False)).status_code == 302
    limited = await client.get(LOGIN, follow_redirects=False)
    assert limited.status_code == 429 and limited.json()["error"]["code"] == "rate_limited"


# ── the callback ─────────────────────────────────────────────────────


async def test_callback_creates_an_ordinary_user_with_a_private_session(
    client, huggingface, make_user
):
    await make_user("owner", role="admin")  # the server already has its administrator
    reply = await _sign_in(client, huggingface, PROFILE, next_path="/agents")
    assert reply.status_code == 302
    assert reply.headers["location"] == "http://testserver/agents"
    assert decode_token(reply.cookies["ag_session"], expected_typ="access")["role"] == "user"
    # The one-time flow cookie is cleared.
    assert any(
        h.startswith("ag_hf_oauth=") and "max-age=0" in h.lower()
        for h in reply.headers.get_list("set-cookie")
    )

    session = (await client.get("/api/v1/auth/session")).json()
    assert session["authenticated"] is True
    assert session["user"]["provider"] == "huggingface"
    assert session["user"]["username"] == "ada-builds"
    assert session["user"]["email"] is None
    assert session["user"]["avatar_url"] == PROFILE["picture"]
    assert session["user"]["role"] == "user"

    sent = huggingface.token_requests[-1]
    assert sent["form"]["grant_type"] == "authorization_code"
    assert sent["form"]["client_id"] == CLIENT_ID
    assert sent["form"]["redirect_uri"] == "http://testserver/api/v1/auth/huggingface/callback"
    assert sent["authorization"] is None  # PKCE only when no client secret is configured


async def test_the_same_person_returns_to_the_same_account(client, huggingface, make_user):
    await make_user("owner", role="admin")
    first = await _sign_in(client, huggingface, PROFILE)
    user_id = decode_token(first.cookies["ag_session"], expected_typ="access")["sub"]
    client.cookies.clear()
    renamed = {**PROFILE, "preferred_username": "ada-renamed", "picture": "http://insecure/a.png"}
    again = await _sign_in(client, huggingface, renamed)
    assert decode_token(again.cookies["ag_session"], expected_typ="access")["sub"] == user_id
    me = (await client.get("/api/v1/auth/me")).json()
    assert me["username"] == "ada-renamed" and me["avatar_url"] is None


async def test_client_secret_is_sent_with_basic_auth_when_configured(
    client, huggingface, set_env, make_user
):
    await make_user("owner", role="admin")
    set_env(hf_oauth_client_secret="s3cret-for-tests")
    reply = await _sign_in(client, huggingface, PROFILE)
    assert reply.status_code == 302 and "ag_session" in reply.cookies
    expected = base64.b64encode(f"{CLIENT_ID}:s3cret-for-tests".encode()).decode()
    assert huggingface.token_requests[-1]["authorization"] == f"Basic {expected}"


async def test_open_redirects_are_refused(client, huggingface, make_user):
    await make_user("owner", role="admin")
    reply = await _sign_in(client, huggingface, PROFILE, next_path="//evil.example/steal")
    assert reply.headers["location"] == "http://testserver/"


def _failure_code(reply: Any) -> str:
    assert reply.status_code == 302
    location = urlsplit(reply.headers["location"])
    assert location.path == "/"
    return parse_qs(location.query)["auth_error"][0]


async def test_a_mismatched_state_signs_nobody_in(client, huggingface):
    query = await _start(client)
    huggingface.issue("code-1", query["code_challenge"], PROFILE)
    reply = await client.get(
        CALLBACK, params={"code": "code-1", "state": "not-the-state"}, follow_redirects=False
    )
    assert _failure_code(reply) == "signin_expired"
    assert "ag_session" not in reply.cookies
    assert huggingface.token_requests == []  # the code is never exchanged


async def test_a_callback_from_another_browser_signs_nobody_in(client, huggingface):
    """Login CSRF: a callback URL replayed without this browser's flow cookie."""
    query = await _start(client)
    huggingface.issue("code-1", query["code_challenge"], PROFILE)
    client.cookies.clear()
    reply = await client.get(
        CALLBACK, params={"code": "code-1", "state": query["state"]}, follow_redirects=False
    )
    assert _failure_code(reply) == "signin_expired"
    assert huggingface.token_requests == []


async def test_a_tampered_flow_cookie_is_refused(client, huggingface):
    query = await _start(client)
    client.cookies.clear()
    reply = await client.get(
        CALLBACK,
        params={"code": "c", "state": query["state"]},
        headers={"Cookie": "ag_hf_oauth=forged.value"},
        follow_redirects=False,
    )
    assert _failure_code(reply) == "signin_expired"


async def test_cancel_and_refusal_are_reported_not_hidden(client, huggingface):
    query = await _start(client)
    cancelled = await client.get(
        CALLBACK,
        params={"error": "access_denied", "state": query["state"]},
        follow_redirects=False,
    )
    assert _failure_code(cancelled) == "huggingface_cancelled"

    huggingface.refuse_token = True
    refused = await _sign_in(client, huggingface, PROFILE)
    assert _failure_code(refused) == "huggingface_failed"
    assert "ag_session" not in refused.cookies


async def test_a_disabled_account_cannot_sign_in(client, huggingface, make_user):
    from sqlalchemy import update

    from app.db.models.user import User
    from app.db.session import get_sessionmaker

    await make_user("owner", role="admin")
    await _sign_in(client, huggingface, PROFILE)
    async with get_sessionmaker()() as session:
        await session.execute(
            update(User).where(User.provider == "huggingface").values(disabled=True)
        )
        await session.commit()
    client.cookies.clear()
    reply = await _sign_in(client, huggingface, PROFILE)
    assert _failure_code(reply) == "account_disabled"
    assert "ag_session" not in reply.cookies


async def test_new_accounts_can_be_turned_off_without_locking_out_existing_ones(
    client, huggingface, set_env, make_user
):
    await make_user("owner", role="admin")
    await _sign_in(client, huggingface, PROFILE)  # an existing Hugging Face account
    client.cookies.clear()
    set_env(hf_oauth_allow_signup="false")
    newcomer = await _sign_in(client, huggingface, {**PROFILE, "sub": "someone-new"})
    assert _failure_code(newcomer) == "signup_disabled"
    assert "ag_session" not in newcomer.cookies
    returning = await _sign_in(client, huggingface, PROFILE)
    assert returning.status_code == 302 and "ag_session" in returning.cookies


async def test_callback_without_configuration_explains_itself(client):
    reply = await client.get(CALLBACK, params={"code": "c", "state": "s"}, follow_redirects=False)
    assert _failure_code(reply) == "huggingface_not_configured"


# ── profile parsing ──────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        (
            {"sub": "abc123", "preferred_username": "  ada  ", "picture": "https://x/a.png"},
            ("abc123", "ada", "https://x/a.png"),
        ),
        ({"sub": "abc123", "name": "Ada L"}, ("abc123", "Ada L", None)),
        ({"sub": "abc12345xyz"}, ("abc12345xyz", "hf-abc12345", None)),
        ({"sub": "abc", "picture": "javascript:alert(1)"}, ("abc", "hf-abc", None)),
        ({"sub": "abc", "preferred_username": "x" * 300}, ("abc", "x" * 128, None)),
    ],
)
def test_profiles_are_bounded_and_sanitised(data, expected) -> None:
    profile = hf_oauth.parse_profile(data)
    assert (profile.id, profile.username, profile.avatar_url) == expected


@pytest.mark.parametrize("sub", [None, "", 42, "has space", "x" * 65, "../etc"])
def test_a_profile_needs_a_valid_user_id(sub) -> None:
    with pytest.raises(hf_oauth.HuggingFaceOAuthError):
        hf_oauth.parse_profile({"sub": sub, "preferred_username": "ada"})


# ── client address behind proxies ────────────────────────────────────


def _request(forwarded: str | None, peer: str = "10.0.0.1") -> Request:
    headers = [(b"x-forwarded-for", forwarded.encode())] if forwarded is not None else []
    return Request({"type": "http", "headers": headers, "client": (peer, 1234)})


@pytest.mark.parametrize(
    ("trust", "hops", "forwarded", "expected"),
    [
        ("false", "1", "203.0.113.9", "10.0.0.1"),  # untrusted header is ignored
        ("true", "1", None, "10.0.0.1"),
        ("true", "1", "203.0.113.9", "203.0.113.9"),
        # A client-invented entry on the left cannot choose the rate-limit key.
        ("true", "1", "1.2.3.4, 203.0.113.9", "203.0.113.9"),
        ("true", "2", "1.2.3.4, 198.51.100.7, 10.0.0.2", "198.51.100.7"),
        ("true", "3", "198.51.100.7", "198.51.100.7"),
        ("true", "1", " , ", "10.0.0.1"),
    ],
)
def test_client_address_uses_only_entries_written_by_trusted_proxies(
    set_env, trust, hops, forwarded, expected
) -> None:
    set_env(trust_proxy=trust, trust_proxy_hops=hops)
    assert client_ip(_request(forwarded)) == expected


# ── the last administrator ───────────────────────────────────────────


async def test_the_only_administrator_cannot_be_deleted(client, make_user):
    _, admin = await make_user("owner", role="admin")
    refused = await client.delete("/api/v1/account?confirm=delete", headers=admin)
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "last_admin"
    assert (await client.get("/api/v1/auth/me", headers=admin)).status_code == 200

    await make_user("second", role="admin")
    assert (await client.delete("/api/v1/account?confirm=delete", headers=admin)).status_code == 204


async def test_a_signed_in_user_can_delete_their_own_account(client, huggingface, make_user):
    await make_user("owner", role="admin")
    await _sign_in(client, huggingface, PROFILE)
    assert (await client.delete("/api/v1/account?confirm=delete")).status_code == 204
    assert (await client.get("/api/v1/auth/me")).status_code == 401
