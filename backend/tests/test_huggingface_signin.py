"""Sign in with Hugging Face (OpenID Connect + PKCE), "Connect Hugging Face models"
(Inference Providers), client addresses behind proxies, and the last-administrator rule
for account deletion.

``FakeHuggingFace`` is a TEST DOUBLE: a local HTTP server that plays Hugging Face's
token and userinfo endpoints and the router's model list, so the real exchange code
runs against it.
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
    """TEST DOUBLE for huggingface.co's /oauth/token and /oauth/userinfo, and the
    Inference Providers router's /v1/models."""

    def __init__(self) -> None:
        self.codes: dict[str, tuple[str, dict[str, Any]]] = {}
        self.tokens: dict[str, dict[str, Any]] = {}
        self.token_requests: list[dict[str, Any]] = []
        self.refuse_token = False
        #: The "scope" field of the token reply (None: not reported, as some replies do).
        self.scope: str | None = None
        self.models = [
            "meta-llama/Llama-3.3-70B-Instruct",
            "openai/gpt-oss-20b",
            "openai/gpt-oss-120b",
        ]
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
                reply: dict[str, Any] = {"access_token": token, "token_type": "bearer"}
                if fake.scope is not None:
                    reply["scope"] = fake.scope
                self._reply(200, reply)

            def do_GET(self) -> None:
                auth = self.headers.get("Authorization", "")
                profile = fake.tokens.get(auth.removeprefix("Bearer "))
                if self.path == "/v1/models" and profile is not None:
                    self._reply(200, {"object": "list", "data": [{"id": m} for m in fake.models]})
                    return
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


# ── Connect Hugging Face models (Inference Providers) ────────────────

CONNECT = "/api/v1/auth/huggingface/models/connect"
PROVIDERS = "/api/v1/providers"


@pytest.fixture
def hf_models(huggingface: FakeHuggingFace, set_env: Any) -> FakeHuggingFace:
    """The OAuth app may grant inference-api; the router is the test double too."""
    set_env(
        hf_oauth_inference="true",
        hf_inference_base_url=f"{huggingface.url}/v1",
        hf_inference_models=json.dumps(
            ["openai/gpt-oss-120b", "zai-org/GLM-5.3-Flash", "openai/gpt-oss-20b"]
        ),
    )
    huggingface.scope = "openid profile inference-api"
    return huggingface


async def _connect(
    client: Any, fake: FakeHuggingFace, headers: dict[str, str], code: str = "code-m"
) -> Any:
    start = await client.get(CONNECT, headers=headers, follow_redirects=False)
    assert start.status_code == 302, start.text
    query = {k: v[0] for k, v in parse_qs(urlsplit(start.headers["location"]).query).items()}
    fake.issue(code, query["code_challenge"], PROFILE)
    return await client.get(
        CALLBACK,
        params={"code": code, "state": query["state"]},
        headers=headers,
        follow_redirects=False,
    )


def _hf_connections(listing: dict[str, Any]) -> list[dict[str, Any]]:
    return [c for c in listing["connections"] if c["kind"] == "huggingface"]


async def test_models_are_offered_only_when_the_app_may_grant_inference(
    client, huggingface, set_env, alice
):
    listing = (await client.get(PROVIDERS, headers=alice)).json()
    assert listing["huggingface_models_available"] is False
    assert listing["huggingface_router_url"] == "https://router.huggingface.co/v1"
    refused = await client.get(CONNECT, headers=alice, follow_redirects=False)
    assert refused.status_code == 404
    assert refused.json()["error"]["code"] == "huggingface_models_unavailable"

    set_env(hf_oauth_inference="true")
    assert (await client.get(PROVIDERS, headers=alice)).json()["huggingface_models_available"]
    # Sign-in itself never asks for more than openid and profile.
    assert (await _start(client))["scope"] == "openid profile"


async def test_connecting_needs_a_signed_in_user(client, hf_models):
    reply = await client.get(CONNECT, follow_redirects=False)
    assert reply.status_code == 401


async def test_connect_asks_for_inference_with_pkce_bound_to_this_browser(client, hf_models, alice):
    start = await client.get(CONNECT, headers=alice, follow_redirects=False)
    query = {k: v[0] for k, v in parse_qs(urlsplit(start.headers["location"]).query).items()}
    assert query["scope"] == "openid profile inference-api"
    assert query["code_challenge_method"] == "S256" and len(query["state"]) >= 32
    assert query["redirect_uri"] == "http://testserver/api/v1/auth/huggingface/callback"
    flow_cookie = next(
        h for h in start.headers.get_list("set-cookie") if h.startswith("ag_hf_oauth=")
    )
    assert "httponly" in flow_cookie.lower()
    assert "path=/api/v1/auth/huggingface" in flow_cookie.lower()


async def test_the_connection_is_private_and_its_token_never_comes_back(
    client, hf_models, alice, bob
):
    reply = await _connect(client, hf_models, alice)
    assert reply.status_code == 302
    assert reply.headers["location"] == "http://testserver/settings/models?hf=connected"

    listing = await client.get(PROVIDERS, headers=alice)
    assert "hf-token-" not in listing.text  # the key is never returned
    (conn,) = _hf_connections(listing.json())
    assert conn["name"] == "Hugging Face (ada-builds)"
    assert conn["base_url"] == f"{hf_models.url}/v1"
    assert conn["has_key"] is True and conn["editable"] is False
    assert conn["default_model"] == "openai/gpt-oss-120b"

    # The stored token reaches the router: its live list, recommended models first.
    models = (await client.get(f"{PROVIDERS}/{conn['id']}/models", headers=alice)).json()
    assert models["models"] == [
        "openai/gpt-oss-120b",
        "openai/gpt-oss-20b",
        "meta-llama/Llama-3.3-70B-Instruct",
    ]  # GLM is recommended but not offered by this router, so it is not listed

    # Another user neither sees nor reaches it.
    assert _hf_connections((await client.get(PROVIDERS, headers=bob)).json()) == []
    other = await client.get(f"{PROVIDERS}/{conn['id']}/models", headers=bob)
    assert other.status_code == 404


async def test_reconnecting_renews_the_same_connection(client, hf_models, alice):
    await _connect(client, hf_models, alice, code="first")
    await _connect(client, hf_models, alice, code="second")
    listing = (await client.get(PROVIDERS, headers=alice)).json()
    (conn,) = _hf_connections(listing)
    models = await client.get(f"{PROVIDERS}/{conn['id']}/models", headers=alice)
    assert models.status_code == 200  # the renewed token (hf-token-1) is the one stored


async def test_the_token_lands_only_in_the_account_that_started(client, hf_models, alice, bob):
    start = await client.get(CONNECT, headers=alice, follow_redirects=False)
    query = {k: v[0] for k, v in parse_qs(urlsplit(start.headers["location"]).query).items()}
    hf_models.issue("code-x", query["code_challenge"], PROFILE)
    # Someone else is signed in by the time Hugging Face sends the browser back.
    reply = await client.get(
        CALLBACK,
        params={"code": "code-x", "state": query["state"]},
        headers=bob,
        follow_redirects=False,
    )
    assert reply.headers["location"].endswith("/settings/models?hf_error=expired")
    assert hf_models.token_requests == []  # the code was never exchanged
    for who in (alice, bob):
        assert _hf_connections((await client.get(PROVIDERS, headers=who)).json()) == []


async def test_a_refused_inference_scope_is_reported_not_saved(client, hf_models, alice):
    hf_models.scope = "openid profile"
    reply = await _connect(client, hf_models, alice)
    assert reply.headers["location"].endswith("/settings/models?hf_error=scope")
    assert _hf_connections((await client.get(PROVIDERS, headers=alice)).json()) == []


async def test_cancelling_the_consent_returns_to_settings(client, hf_models, alice):
    start = await client.get(CONNECT, headers=alice, follow_redirects=False)
    state = parse_qs(urlsplit(start.headers["location"]).query)["state"][0]
    reply = await client.get(
        CALLBACK,
        params={"error": "access_denied", "state": state},
        headers=alice,
        follow_redirects=False,
    )
    assert reply.headers["location"].endswith("/settings/models?hf_error=cancelled")


async def test_a_hugging_face_connection_changes_only_by_reconnecting(client, hf_models, alice):
    await _connect(client, hf_models, alice)
    (conn,) = _hf_connections((await client.get(PROVIDERS, headers=alice)).json())
    for change in ({"api_key": "sk-elsewhere"}, {"base_url": "https://example.com/v1"}):
        refused = await client.patch(f"{PROVIDERS}/{conn['id']}", json=change, headers=alice)
        assert refused.status_code == 409
        assert refused.json()["error"]["code"] == "connection_managed_by_huggingface"
    renamed = await client.patch(f"{PROVIDERS}/{conn['id']}", json={"name": "HF"}, headers=alice)
    assert renamed.status_code == 200 and renamed.json()["name"] == "HF"
    deleted = await client.delete(f"{PROVIDERS}/{conn['id']}", headers=alice)
    assert deleted.status_code == 204
    assert _hf_connections((await client.get(PROVIDERS, headers=alice)).json()) == []


def test_production_requires_an_https_router() -> None:
    from app.settings import Settings

    problems = Settings(
        hf_oauth_client_id=CLIENT_ID,
        hf_oauth_inference=True,
        hf_inference_base_url="http://router.example/v1",
    ).production_problems()
    assert "AG_HF_INFERENCE_BASE_URL must be an https:// address." in problems


def test_a_space_offers_models_only_when_its_metadata_declares_inference(monkeypatch) -> None:
    """hf/serve.py maps the Space's injected OAUTH_SCOPES (from ``hf_oauth_scopes``)."""
    import importlib.util
    import os
    from pathlib import Path

    path = Path(__file__).resolve().parents[2] / "hf" / "serve.py"
    spec = importlib.util.spec_from_file_location("hf_serve_under_test", path)
    assert spec and spec.loader
    serve = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(serve)
    for key in ("AG_HF_OAUTH_CLIENT_ID", "AG_HF_OAUTH_PROVIDER_URL", "AG_HF_OAUTH_INFERENCE"):
        monkeypatch.setenv(key, "placeholder")  # restored (removed) after the test
        monkeypatch.delenv(key)
    monkeypatch.setenv("OAUTH_CLIENT_ID", "space-client")
    monkeypatch.setenv("OPENID_PROVIDER_URL", "https://huggingface.co")

    monkeypatch.setenv("OAUTH_SCOPES", "openid profile")
    assert serve.configure_huggingface_signin()
    assert "AG_HF_OAUTH_INFERENCE" not in os.environ

    monkeypatch.setenv("OAUTH_SCOPES", "openid profile inference-api")
    assert serve.configure_huggingface_signin()
    assert os.environ["AG_HF_OAUTH_INFERENCE"] == "true"
