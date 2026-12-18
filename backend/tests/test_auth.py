"""Sign-in modes, sessions, revocation and browser protections."""

from __future__ import annotations

from typing import Any

import pytest

from app.security import oauth
from app.security.jwt import decode_token, issue_token

CREDS = {"email": "Ada@Example.com", "password": "correct horse battery"}


async def _register(client: Any, **overrides: Any) -> Any:
    return await client.post("/api/v1/auth/register", json={**CREDS, **overrides})


# ── session ──────────────────────────────────────────────────────────


async def test_session_reports_how_sign_in_works(client):
    body = (await client.get("/api/v1/auth/session")).json()
    assert body == {
        "auth_mode": "password",
        "authenticated": False,
        "user": None,
        "signup_allowed": True,
        "github_enabled": False,
        "huggingface_enabled": False,
    }


async def test_protected_routes_need_a_session(client):
    for path in (
        "/api/v1/agents",
        "/api/v1/runs",
        "/api/v1/providers",
        "/api/v1/usage",
        "/api/v1/auth/me",
    ):
        reply = await client.get(path)
        assert reply.status_code == 401, path
        assert reply.json()["error"]["code"] == "authentication_required"


# ── password accounts ────────────────────────────────────────────────


async def test_register_login_and_me(client):
    created = await _register(client)
    assert created.status_code == 201
    user = created.json()["user"]
    assert user["email"] == "ada@example.com" and user["role"] == "admin"  # first account
    assert "ag_session" in created.cookies and "HttpOnly" in created.headers["set-cookie"]

    client.cookies.clear()
    login = await client.post("/api/v1/auth/login", json=CREDS)
    assert login.status_code == 200
    token = login.json()["access_token"]
    client.cookies.clear()
    me = await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.json()["username"] == "ada"
    second = await _register(client, email="bob@example.com")
    assert second.json()["user"]["role"] == "user"


async def test_passwords_are_hashed_with_argon2(client):
    from sqlalchemy import select

    from app.db.models.user import User
    from app.db.session import get_sessionmaker

    await _register(client)
    async with get_sessionmaker()() as session:
        stored = (await session.execute(select(User.password_hash))).scalar_one()
    assert stored.startswith("$argon2id$") and CREDS["password"] not in stored


async def test_login_failures_do_not_reveal_which_part_was_wrong(client):
    await _register(client)
    client.cookies.clear()
    wrong_password = await client.post(
        "/api/v1/auth/login", json={**CREDS, "password": "nope nope nope"}
    )
    unknown = await client.post(
        "/api/v1/auth/login", json={"email": "ghost@example.com", "password": "x" * 12}
    )
    assert wrong_password.status_code == unknown.status_code == 401
    assert wrong_password.json()["error"] == {
        **unknown.json()["error"],
        "request_id": wrong_password.json()["error"]["request_id"],
    }


@pytest.mark.parametrize(
    ("payload", "code"),
    [
        ({"email": "not-an-email"}, "email_invalid"),
        ({"password": "short"}, "validation_failed"),
    ],
)
async def test_register_validates_input(client, payload, code):
    reply = await _register(client, **payload)
    assert reply.status_code == 422 and reply.json()["error"]["code"] == code


async def test_duplicate_account_and_closed_signup(client, set_env):
    await _register(client)
    assert (await _register(client)).json()["error"]["code"] == "account_exists"
    set_env(allow_signup="false")
    closed = await _register(client, email="late@example.com")
    assert closed.status_code == 403 and closed.json()["error"]["code"] == "signup_disabled"
    assert (await client.get("/api/v1/auth/session")).json()["signup_allowed"] is False


async def test_sign_in_is_rate_limited(client, set_env):
    set_env(rate_limit_auth_per_minute="3")
    for _ in range(3):
        await client.post("/api/v1/auth/login", json=CREDS)
    blocked = await client.post("/api/v1/auth/login", json=CREDS)
    assert blocked.status_code == 429 and blocked.json()["error"]["code"] == "rate_limited"
    assert int(blocked.headers["retry-after"]) >= 1


# ── revocation ───────────────────────────────────────────────────────


async def test_logout_revokes_the_token(client):
    token = (await _register(client)).json()["access_token"]
    client.cookies.clear()
    headers = {"Authorization": f"Bearer {token}"}
    assert (await client.get("/api/v1/auth/me", headers=headers)).status_code == 200
    assert (await client.post("/api/v1/auth/logout", headers=headers)).status_code == 200
    assert (await client.get("/api/v1/auth/me", headers=headers)).status_code == 401


async def test_refresh_tokens_are_single_use(client):
    pair = (await _register(client)).json()
    client.cookies.clear()
    first = await client.post("/api/v1/auth/refresh", json={"refresh_token": pair["refresh_token"]})
    assert first.status_code == 200 and first.json()["access_token"] != pair["access_token"]
    client.cookies.clear()
    replay = await client.post(
        "/api/v1/auth/refresh", json={"refresh_token": pair["refresh_token"]}
    )
    assert replay.status_code == 401
    wrong_type = await client.post(
        "/api/v1/auth/refresh", json={"refresh_token": pair["access_token"]}
    )
    assert wrong_type.status_code == 401


async def test_sign_out_everywhere_invalidates_all_tokens(client):
    pair = (await _register(client)).json()
    client.cookies.clear()
    headers = {"Authorization": f"Bearer {pair['access_token']}"}
    assert (await client.post("/api/v1/auth/logout-all", headers=headers)).status_code == 200
    assert (await client.get("/api/v1/auth/me", headers=headers)).status_code == 401
    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": pair["refresh_token"]})
    ).status_code == 401


async def test_forged_expired_and_orphaned_tokens_are_rejected(client, make_user):
    import jwt as pyjwt

    forged = pyjwt.encode(
        {"sub": "x", "typ": "access", "exp": 9999999999},
        "another-secret-of-sufficient-length-xx",
        "HS256",
    )
    unsigned = pyjwt.encode({"sub": "x", "typ": "access", "exp": 9999999999}, "", algorithm="none")
    ghost = issue_token(subject="no-such-user", role="admin", typ="access")
    refresh_as_access = issue_token(subject="x", role="user", typ="refresh")
    for token in (forged, unsigned, ghost, refresh_as_access, "garbage"):
        reply = await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
        assert reply.status_code == 401, token


async def test_role_in_a_token_is_not_trusted(client, make_user):
    uid, _ = await make_user("eve", role="user")
    elevated = issue_token(subject=uid, role="admin", typ="access")
    reply = await client.get(
        "/api/v1/admin/overview", headers={"Authorization": f"Bearer {elevated}"}
    )
    assert reply.status_code == 403 and reply.json()["error"]["code"] == "admin_required"


# ── local mode ───────────────────────────────────────────────────────


async def test_local_mode_has_one_built_in_user_and_no_sign_in(client, set_env):
    set_env(auth_mode="local")
    session = (await client.get("/api/v1/auth/session")).json()
    assert session["authenticated"] is True and session["user"]["provider"] == "local"
    assert (await client.get("/api/v1/agents")).status_code == 200
    assert (await _register(client)).json()["error"]["code"] == "auth_mode_mismatch"


async def test_local_mode_only_answers_to_local_host_names(client, set_env):
    set_env(auth_mode="local")
    rebound = await client.get("/api/v1/agents", headers={"Host": "attacker.example"})
    assert rebound.status_code == 400 and rebound.json()["error"]["code"] == "host_not_allowed"
    assert (
        await client.get("/api/v1/agents", headers={"Host": "localhost:8000"})
    ).status_code == 200


async def test_cross_site_writes_are_rejected(client, set_env):
    set_env(auth_mode="local")
    body = {"prompt": "x", "planner": "rules"}
    hostile = await client.post(
        "/api/v1/agents/plan", json=body, headers={"Origin": "https://evil.example"}
    )
    assert hostile.status_code == 403 and hostile.json()["error"]["code"] == "origin_not_allowed"
    own = await client.post(
        "/api/v1/agents/plan", json=body, headers={"Origin": "http://localhost:5173"}
    )
    assert own.status_code == 200
    no_origin = await client.post("/api/v1/agents/plan", json=body)
    assert no_origin.status_code == 200


async def test_cors_does_not_allow_arbitrary_origins(client):
    reply = await client.options(
        "/api/v1/agents",
        headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"},
    )
    assert "access-control-allow-origin" not in reply.headers
    allowed = await client.options(
        "/api/v1/agents",
        headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET"},
    )
    assert allowed.headers["access-control-allow-origin"] == "http://localhost:5173"


# ── GitHub ───────────────────────────────────────────────────────────


async def test_github_login_needs_configuration(client):
    reply = await client.get("/api/v1/auth/github/login", follow_redirects=False)
    assert reply.status_code == 503 and reply.json()["error"]["code"] == "github_not_configured"


async def test_github_login_redirects_with_signed_state(client, set_env):
    set_env(auth_mode="github", github_client_id="id", github_client_secret="secret")
    for path in ("/api/v1/auth/github/login", "/api/auth/github/login"):
        reply = await client.get(f"{path}?next=/agents", follow_redirects=False)
        assert reply.status_code == 302
        assert reply.headers["location"].startswith("https://github.com/login/oauth/authorize")
    token = oauth.sign_state({"next": "/x"})
    assert oauth.verify_state(token) == {"next": "/x"}
    with pytest.raises(oauth.OAuthError):
        oauth.verify_state(token[:-2] + "zz")


async def test_github_callback_creates_the_user_and_refuses_open_redirects(
    client, set_env, monkeypatch
):
    set_env(auth_mode="github", github_client_id="id", github_client_secret="secret")

    async def fake_exchange(code: str, *, redirect_uri: str) -> str:
        return "gh-token"

    async def fake_profile(token: str) -> oauth.GitHubProfile:
        return oauth.GitHubProfile(
            id="42", username="octo", email="octo@example.com", avatar_url=None
        )

    monkeypatch.setattr(oauth, "exchange_code", fake_exchange)
    monkeypatch.setattr(oauth, "fetch_profile", fake_profile)
    state = oauth.sign_state({"next": "//evil.example/steal"})
    reply = await client.get(
        f"/api/auth/github/callback?code=c&state={state}", follow_redirects=False
    )
    assert reply.status_code == 302 and reply.headers["location"] == "http://testserver/"
    payload = decode_token(reply.cookies["ag_session"], expected_typ="access")
    assert payload["role"] == "admin"
    bad = await client.get(
        "/api/auth/github/callback?code=c&state=tampered", follow_redirects=False
    )
    assert bad.status_code == 400 and bad.json()["error"]["code"] == "oauth_state_invalid"
