#!/usr/bin/env bash
# Exercise the exact image before deployment, using disposable credentials only.
set -euo pipefail
image="${1:?Usage: bash hf/smoke.sh image}"
name="agent-generator-hf-smoke-$$"
password="$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')"
setup_name="$name-setup"
trap 'docker rm -f "$name" "$setup_name" >/dev/null 2>&1 || true' EXIT

# A fresh or duplicated Space must not crash or expose the platform before setup.
docker run -d --name "$setup_name" -p 127.0.0.1::7860 \
  -e HF_SPACE_HOST=example-agent-generator.hf.space "$image" >/dev/null
setup_port="$(docker port "$setup_name" 7860/tcp | head -n1 | awk -F: '{print $NF}')"
setup_base="http://127.0.0.1:$setup_port"
for i in $(seq 1 60); do
  if curl -fsS "$setup_base/livez" >/dev/null 2>&1; then break; fi
  sleep 2
done
if ! curl -fsS "$setup_base/" | grep -q 'Setup required'; then
  docker logs "$setup_name"
  exit 1
fi
for endpoint in /readyz /healthz /api/v1/auth/session /api/v1/capabilities /api/v1/agents /api/openapi.json; do
  test "$(curl -sS -o /dev/null -w '%{http_code}' "$setup_base$endpoint")" = 503
done
test "$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$setup_base/api/v1/auth/register")" = 503
docker rm -f "$setup_name" >/dev/null
echo "PASS: unconfigured Space is live but not ready; platform routes unavailable"

docker run -d --name "$name" -p 127.0.0.1::7860 \
  -e HF_SPACE_HOST=example-agent-generator.hf.space \
  -e AG_HF_ADMIN_EMAIL=owner@example.com -e "AG_HF_ADMIN_PASSWORD=$password" \
  -e OAUTH_CLIENT_ID=smoke-client-id -e OPENID_PROVIDER_URL=https://huggingface.co \
  -e "OAUTH_SCOPES=openid profile inference-api" \
  "$image" >/dev/null
# Docker may allocate a different host port after a restart. Resolve it
# on every attempt; only publish the base URL once real readiness succeeds.
wait_ready() {
  local port candidate i
  for i in $(seq 1 60); do
    port="$(docker port "$name" 7860/tcp 2>/dev/null | awk -F: '/^127\.0\.0\.1:/ {print $NF; exit}')" || port=""
    if [[ "$port" =~ ^[0-9]+$ ]]; then
      candidate="http://127.0.0.1:$port"
      if curl --connect-timeout 2 --max-time 5 -fsS "$candidate/readyz" >/dev/null 2>&1; then
        base="$candidate"
        echo "PASS: platform ready on host port $port"
        return 0
      fi
    fi
    if [ "$(docker inspect --format '{{.State.Running}}' "$name")" != true ]; then
      break
    fi
    sleep 2
  done
  echo "ERROR: platform did not become ready" >&2
  docker inspect --format 'status={{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}' "$name" >&2 || true
  docker port "$name" >&2 || true
  docker logs --tail 100 "$name" >&2 || true
  return 1
}

wait_ready
BASE="$base" SMOKE_PASSWORD="$password" python3 - <<'PYSMOKE'
import http.client, json, os, urllib.request, urllib.error
from urllib.parse import parse_qs, urlsplit
base = os.environ["BASE"]
space = "https://example-agent-generator.hf.space"
def request(path, body=None, token=None, headers=None, method=None):
    h = dict(headers or {})
    if body is not None: h["Content-Type"] = "application/json"
    if token: h["Authorization"] = "Bearer " + token
    data = None if body is None else json.dumps(body).encode()
    with urllib.request.urlopen(urllib.request.Request(base + path, data=data, headers=h, method=method), timeout=10) as r:
        return r.read(), r.headers

def get(path, **kw): return json.loads(request(path, **kw)[0])
def raw(path, method="GET", headers=None):
    """One request without following redirects: (status, headers)."""
    parts = urlsplit(base)
    conn = http.client.HTTPConnection(parts.hostname, parts.port, timeout=10)
    conn.request(method, path, headers=headers or {})
    reply = conn.getresponse()
    reply.read()
    conn.close()
    return reply.status, reply.headers
def expect_denial(path, status, **kw):
    try:
        request(path, **kw)
    except urllib.error.HTTPError as e:
        assert e.code == status, (path, e.code)
    else:
        raise AssertionError(f"{path} unexpectedly allowed")

body, headers = request("/")
assert b"<html" in body.lower() and headers.get("X-Frame-Options") == "DENY"
frame, frame_headers = request("/", headers={"Sec-Fetch-Dest": "iframe"})
assert frame == body, "Embedded and direct entry must use the same React bundle"
assert frame_headers.get("X-Frame-Options") is None
assert "frame-ancestors https://huggingface.co" in frame_headers["Content-Security-Policy"]
_, private_headers = request("/settings", headers={"Sec-Fetch-Dest":"iframe"})
assert private_headers.get("X-Frame-Options") == "DENY"
session = get("/api/v1/auth/session")
assert session["auth_mode"] == "password" and not session["authenticated"] and not session["signup_allowed"], session
assert session["huggingface_enabled"], "hf_oauth: true must turn on Hugging Face sign-in"
caps = get("/api/v1/capabilities")
assert caps["execution_enabled"] and caps["runtime_version"]
# Per-person limits from hf/Dockerfile (a Space variable replaces any of them).
limits = caps["limits"]
assert limits["max_concurrent_runs"] == 1 and limits["max_runs_per_day"] == 20, limits
assert limits["max_agents"] == 20 and limits["max_knowledge_files"] == 20, limits
assert any(f["id"] == "langgraph" and f["support"] == "run" for f in caps["frameworks"])
expect_denial("/api/v1/agents", 401)
expect_denial("/api/v1/auth/register", 403, body={"email":"other@example.com","password":"temporary-password"})
login = get("/api/v1/auth/login", body={"email":"owner@example.com","password":os.environ["SMOKE_PASSWORD"]})
assert login["user"]["role"] == "admin"
get("/api/v1/agents", token=login["access_token"])
ob = get("/api/v1/ollabridge/status", token=login["access_token"])
assert ob["default_server_url"] == "https://app.ollabridge.com" and not ob["paired"]
expect_denial("/api/v1/ollabridge/status", 401)
# The configured owner is the only administrator and cannot delete that account.
expect_denial("/api/v1/account?confirm=delete", 409, token=login["access_token"], method="DELETE")
get("/api/v1/agents", token=login["access_token"])
print("PASS: owner is admin; registration refused; last administrator protected")

# Hugging Face sign-in: PKCE, minimal scopes, the Space's own callback, and a
# signed, HttpOnly, Secure flow cookie bound to this browser.
status, h = raw("/api/v1/auth/huggingface/login?next=/agents")
assert status == 302, status
location = urlsplit(h["Location"])
query = {k: v[0] for k, v in parse_qs(location.query).items()}
assert f"{location.scheme}://{location.netloc}{location.path}" == "https://huggingface.co/oauth/authorize", location
assert query["client_id"] == "smoke-client-id" and query["response_type"] == "code"
assert query["redirect_uri"] == space + "/api/v1/auth/huggingface/callback", query
assert query["scope"] == "openid profile" and query["code_challenge_method"] == "S256"
cookie = h["Set-Cookie"].lower()
assert cookie.startswith("ag_hf_oauth=") and "httponly" in cookie and "secure" in cookie and "samesite=lax" in cookie
# A callback without this browser's flow cookie signs nobody in.
status, h = raw("/api/v1/auth/huggingface/callback?code=x&state=" + query["state"])
assert status == 302 and h["Location"] == space + "/?auth_error=signin_expired", (status, h["Location"])
assert "ag_session" not in (h.get("Set-Cookie") or "")
print("PASS: Hugging Face sign-in redirect, PKCE, flow cookie and replay refusal")

# "Connect Hugging Face models": offered because the Space declares inference-api
# (OAUTH_SCOPES, injected from hf_oauth_scopes), and a separate consent from sign-in.
providers = get("/api/v1/providers", token=login["access_token"])
assert providers["huggingface_models_available"], providers
assert providers["huggingface_router_url"] == "https://router.huggingface.co/v1", providers
status, h = raw("/api/v1/auth/huggingface/models/connect")
assert status == 401, status  # only for a signed-in user
status, h = raw("/api/v1/auth/huggingface/models/connect",
                headers={"Authorization": "Bearer " + login["access_token"]})
assert status == 302, status
query = {k: v[0] for k, v in parse_qs(urlsplit(h["Location"]).query).items()}
assert query["scope"] == "openid profile inference-api" and query["code_challenge_method"] == "S256", query
assert query["redirect_uri"] == space + "/api/v1/auth/huggingface/callback", query
print("PASS: Connect Hugging Face models is a separate inference-api consent")

# The guest builder is gone; its old address leads to sign-in.
status, h = raw("/guest")
assert status == 302 and h["Location"] == "/", (status, h.get("Location"))
status, _ = raw("/guest/generate", method="POST", headers={"Origin": space, "Content-Type": "application/json"})
assert status in (404, 405), status
assert not get("/api/v1/auth/session")["authenticated"]
expect_denial("/api/v1/agents", 401)
print("PASS: no guest builder; no session without sign-in")
print("PASS: real platform, session, capabilities, auth, SPA, iframe entry and readiness")
PYSMOKE

# Verify migration and failure cases in a separate process with disposable files.
docker exec -i "$name" python - <<'PYKEYS'
import os
import secrets
from pathlib import Path
from tempfile import TemporaryDirectory
from cryptography.fernet import Fernet
from app.settings import Settings
from serve import configure_security_keys, load_security_file, PreviewConfigurationError

def config(root, **kwargs):
    os.environ.pop("AG_JWT_SECRET", None)
    os.environ.pop("AG_SECRETS_KEY", None)
    return Settings(data_dir=root, database_url=f"sqlite+aiosqlite:///{root / 'db.sqlite'}", **kwargs)

def denied(settings):
    try:
        configure_security_keys(settings)
    except PreviewConfigurationError:
        return
    raise AssertionError("Unsafe key configuration accepted")

with TemporaryDirectory() as tmp:
    root = Path(tmp)
    fresh = root / "fresh"
    configure_security_keys(config(fresh))
    initial = load_security_file(fresh / "hf-security.json")
    assert initial is not None
    configure_security_keys(config(fresh))
    assert load_security_file(fresh / "hf-security.json") == initial
    denied(config(fresh, secrets_key=Fernet.generate_key().decode()))
    assert load_security_file(fresh / "hf-security.json") == initial

    existing = root / "existing"
    existing.mkdir()
    (existing / "db.sqlite").touch()
    denied(config(existing))
    assert not (existing / "hf-security.json").exists()
    jwt = secrets.token_hex(32)
    fernet = Fernet.generate_key().decode()
    configure_security_keys(config(existing, jwt_secret=jwt, secrets_key=fernet))
    assert load_security_file(existing / "hf-security.json") == {"jwt": jwt, "fernet": fernet}
    configure_security_keys(config(existing))
    assert load_security_file(existing / "hf-security.json") == {"jwt": jwt, "fernet": fernet}
    (existing / "hf-security.json").chmod(0o644)
    denied(config(existing))

print("PASS: key reuse, existing database protection, legacy adoption and file permissions")
PYKEYS

# Generated keys survive a restart of the same container. Compare privately;
# never print either key or a digest to the logs.
fingerprint() {
  docker exec "$name" python -c 'import hashlib, pathlib, stat; p=pathlib.Path("/app/data/hf-security.json"); assert stat.S_IMODE(p.stat().st_mode)==0o600; print(hashlib.sha256(p.read_bytes()).hexdigest())'
}
before="$(fingerprint)"
docker restart "$name" >/dev/null
wait_ready
test "$before" = "$(fingerprint)"
# Confirm the same owner can still sign in after restart, not merely that the
# key file and health endpoint exist. Do not print the returned access token.
BASE="$base" SMOKE_PASSWORD="$password" python3 - <<'PYRESTART'
import json, os, urllib.request
base = os.environ["BASE"]
body = json.dumps({"email": "owner@example.com", "password": os.environ["SMOKE_PASSWORD"]}).encode()
req = urllib.request.Request(base + "/api/v1/auth/login", data=body, headers={"Content-Type": "application/json"})
with urllib.request.urlopen(req, timeout=10) as response:
    login = json.load(response)
assert login["user"]["role"] == "admin"
req = urllib.request.Request(base + "/api/v1/agents", headers={"Authorization": "Bearer " + login["access_token"]})
with urllib.request.urlopen(req, timeout=10) as response:
    assert response.status == 200
print("PASS: owner login and authenticated API after restart")
PYRESTART
echo "PASS: automatically generated private keys retained across restart"
