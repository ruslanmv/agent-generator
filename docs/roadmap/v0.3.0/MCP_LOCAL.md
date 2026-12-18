# Local MCP gateway: how to try it

v0.3.0 milestone M1 serves MCP tools at `/mcp` on a **local, single-user** server only.
Remote assistants (ChatGPT, Claude on the web, and others) cannot connect until OAuth
(M2) exists. Design and limits: [ADR-001](adr/ADR-001-mcp-sdk-transport.md),
[ADR-002](adr/ADR-002-mcp-auth.md), [threat model](adr/THREAT_MODEL.md).

## Enable it

```bash
uv pip install --python .venv/Scripts/python.exe -e "./backend[mcp]"   # mcp==2.3.0
# If the resolver wants to upgrade Starlette past what FastAPI supports, pin it:
#   uv pip install --python .venv/Scripts/python.exe "mcp==2.3.0" "starlette==0.48.0" "fastapi==0.116.2"

cd backend
AG_AUTH_MODE=local AG_MCP_ENABLED=true AG_PUBLIC_URL=http://127.0.0.1:8000 \
  ../.venv/Scripts/python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Use `.venv/bin/python` on Linux/macOS. The endpoint is `http://127.0.0.1:8000/mcp`
(Streamable HTTP, stateless, JSON responses).

It answers only when all of these hold; otherwise it refuses with a JSON error:

- `AG_AUTH_MODE=local` and `AG_TRUST_PROXY` is not set (else `503 mcp_unavailable`);
- the client connects from this machine, directly (no forwarding headers);
- `Host` is `localhost`, `127.0.0.1` or `[::1]` (with any port);
- `Origin`, if sent, is a loopback http(s) origin.

Do not bind the server to `0.0.0.0` for MCP: remote peers are refused anyway.
Without the `mcp` package the server still starts and `/mcp` answers `503`.

## The consent flow

1. The assistant calls `agent_plan` (a goal, or a `template_id`). The result has a
   `draft_id`, `spec_hash` and a `review_url` such as
   `http://127.0.0.1:8000/review/drf_…` (built from `AG_PUBLIC_URL`).
2. You open the review page in Studio, read the tasks, tools and their permissions,
   the model, warnings and the hash, and click **Approve this specification**.
3. Studio shows an approval reference (`apr_…`) once. It works once, for that draft,
   hash and account, for 10 minutes. Give it to the assistant.
4. The assistant calls `agent_create` with `draft_id`, `approved_hash`, `approval_ref`
   and an `idempotency_key`. Repeating the same call returns the same agent.
5. `agent_export` returns the archive's metadata and SHA-256; download it in Studio.

The review page is part of the web app: serve it with `AG_SPA_DIR` pointing at
`frontend/dist`, or run Vite (`npm run dev` in `frontend/`, which proxies `/api`) and set
`AG_PUBLIC_URL` to the Vite address so review links open there.

## What was actually run (2026-12-18, Windows 11)

**Automated tests** (`bash scripts/dev/test.sh backend`): `backend/tests/test_mcp_protocol.py`,
`test_mcp_consent.py`, `test_mcp_transport.py`, `test_mcp_http.py`, `test_mcp_parity.py`,
`test_mcp_drafts_api.py`. They use the SDK 2.3.0 client in process (a test double with a
fixed principal, `tests/mcp_support.py`) and over Streamable HTTP through the ASGI app.

**Loopback smoke check** over a real socket: `scripts/dev/mcp_smoke.py` starts uvicorn
on `127.0.0.1` with a temporary database and drives it with the SDK client. Result:

```
protocol_legacy 2025-11-25 · protocol_auto 2026-07-28 · 10 tools
agent_plan (rules) → Studio approve → agent_create → replay (replayed: true) → agent_export
draft hash == created hash == export hash == REST X-Agent-Spec-Hash
invented approval reference → approval_not_found
raw initialize offering 2025-06-18 → 200, "2025-06-18", no Mcp-Session-Id
Origin https://evil.example → 403 · X-Forwarded-For → 403 · Host evil.example → 400
```

Run it again with `.venv/Scripts/python.exe scripts/dev/mcp_smoke.py`.

**MCP Inspector: NOT RUN.** The current release (`@modelcontextprotocol/inspector`
2.20.0) has dependencies that require Node.js 22 or later; the WSL environment used
here has Node.js 20.20.2, and `npm install` stalled twice and was stopped. No
Inspector result is claimed. With Node.js 22+, the expected command is the Inspector's
CLI mode pointed at `http://127.0.0.1:8000/mcp` with the Streamable HTTP transport; check
`npx @modelcontextprotocol/inspector --help` for the flags of the installed version.
From WSL, this needs mirrored networking (`networkingMode=mirrored` in `.wslconfig`) so
that the request arrives from `127.0.0.1`; with NAT networking the gateway refuses it as
a remote peer, as designed.

**Assistants:** ChatGPT, Claude, Claude Code and Codex were not connected. A local
desktop client that speaks Streamable HTTP to `http://127.0.0.1:8000/mcp` should work in
principle; this is not verified.

## Troubleshooting

| Answer | Meaning |
|---|---|
| 404 on `/mcp` | `AG_MCP_ENABLED` is not `true` |
| 503 `mcp_unavailable` | not local auth mode, `AG_TRUST_PROXY` set, the SDK is missing, or the server is still starting |
| 403 `mcp_local_only` | the request came from another machine or through a proxy |
| 421 / 400 `host_not_allowed` | the `Host` header is not a loopback name |
| 403 `origin_not_allowed` | sent from a web page that is not on localhost |
| 429 `rate_limited` | more than `AG_MCP_RATE_LIMIT_PER_MINUTE` requests in a minute; see `Retry-After` |
| 413 | request body over `AG_MCP_MAX_BODY_BYTES` |
