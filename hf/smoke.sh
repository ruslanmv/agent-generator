#!/usr/bin/env bash
# Exercise the exact image before deployment, using disposable credentials only.
set -euo pipefail
image="${1:?Usage: bash hf/smoke.sh image}"
name="agent-generator-hf-smoke-$$"
password="$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')"
jwt="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
key="$(python3 -c 'import os,base64; print(base64.urlsafe_b64encode(os.urandom(32)).decode())')"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
docker run -d --name "$name" -p 127.0.0.1::7860 \
  -e AG_PUBLIC_URL=https://localhost:7860 \
  -e AG_HF_ADMIN_EMAIL=owner@example.com -e "AG_HF_ADMIN_PASSWORD=$password" \
  -e "AG_JWT_SECRET=$jwt" -e "AG_SECRETS_KEY=$key" "$image" >/dev/null
port="$(docker port "$name" 7860/tcp | head -n1 | awk -F: '{print $NF}')"
base="http://127.0.0.1:$port"
for i in $(seq 1 60); do
  if curl -fsS "$base/readyz" >/dev/null 2>&1; then break; fi
  sleep 2
done
if ! curl -fsS "$base/readyz" >/dev/null; then docker logs "$name"; exit 1; fi
BASE="$base" SMOKE_PASSWORD="$password" python3 - <<'PYSMOKE'
import json, os, urllib.request, urllib.error
base = os.environ["BASE"]
def request(path, body=None, token=None, headers=None, method=None):
    h = dict(headers or {})
    if body is not None: h["Content-Type"] = "application/json"
    if token: h["Authorization"] = "Bearer " + token
    data = None if body is None else json.dumps(body).encode()
    with urllib.request.urlopen(urllib.request.Request(base + path, data=data, headers=h, method=method), timeout=10) as r:
        return r.read(), r.headers

def get(path, **kw): return json.loads(request(path, **kw)[0])
def expect_denial(path, status, **kw):
    try:
        request(path, **kw)
    except urllib.error.HTTPError as e:
        assert e.code == status, (path, e.code)
    else:
        raise AssertionError(f"{path} unexpectedly allowed")

body, headers = request("/")
assert b"<html" in body.lower() and headers.get("X-Frame-Options") == "DENY"
assert b"Open Agent Generator" in request("/", headers={"Sec-Fetch-Dest": "iframe"})[0]
session = get("/api/v1/auth/session")
assert session["auth_mode"] == "password" and not session["authenticated"] and not session["signup_allowed"], session
caps = get("/api/v1/capabilities")
assert caps["execution_enabled"] and caps["runtime_version"]
assert any(f["id"] == "langgraph" and f["support"] == "run" for f in caps["frameworks"])
expect_denial("/api/v1/agents", 401)
expect_denial("/api/v1/auth/register", 403, body={"email":"other@example.com","password":"temporary-password"})
login = get("/api/v1/auth/login", body={"email":"owner@example.com","password":os.environ["SMOKE_PASSWORD"]})
assert login["user"]["role"] == "admin"
get("/api/v1/agents", token=login["access_token"])
expect_denial("/api/v1/account", 403, token=login["access_token"], method="DELETE")
print("PASS: real platform, session, capabilities, auth, SPA, iframe entry and readiness")
PYSMOKE
