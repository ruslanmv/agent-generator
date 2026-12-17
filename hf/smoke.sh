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
  -e AG_HF_ADMIN_EMAIL=owner@example.com -e "AG_HF_ADMIN_PASSWORD=$password" "$image" >/dev/null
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
frame = request("/", headers={"Sec-Fetch-Dest": "iframe"})[0]
assert b"Open Agent Generator" in frame
assert b"https://example-agent-generator.hf.space" in frame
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

# Generated keys survive a restart of the same container. Compare privately;
# never print either key or a digest to the logs.
fingerprint() {
  docker exec "$name" python -c 'import hashlib, pathlib, stat; p=pathlib.Path("/app/data/hf-security.json"); assert stat.S_IMODE(p.stat().st_mode)==0o600; print(hashlib.sha256(p.read_bytes()).hexdigest())'
}
before="$(fingerprint)"
docker restart "$name" >/dev/null
for i in $(seq 1 60); do
  if curl -fsS "$base/readyz" >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -fsS "$base/readyz" >/dev/null
test "$before" = "$(fingerprint)"
echo "PASS: automatically generated private keys retained across restart"
