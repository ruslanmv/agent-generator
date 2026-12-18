# ADR-001: MCP SDK, transport and lifecycle

- **Status:** accepted for milestone M1 (local only). M2 parts are marked NOT IMPLEMENTED.
- **Date:** 2026-12-18
- **Tasks:** AGF-002 (this ADR), AGF-011, AGF-014, AGF-020 (partial)
- **Related:** [ADR-002 (auth)](ADR-002-mcp-auth.md), [threat model](THREAT_MODEL.md),
  [TOOL_CONTRACTS.md](../TOOL_CONTRACTS.md), [local how-to](../MCP_LOCAL.md)

## Context

v0.3.0 adds a Model Context Protocol (MCP) gateway so an AI assistant can plan,
create and export agents for its user. It must be an adapter over the same
application services as the REST API, not a second engine, and it must never accept
identity, consent or file paths from the model.

The repository already contains a different MCP server: the Matrix builder's local
stdio server (`src/agent_generator/mcp_server.py`, [docs/mcp-01.md](../../../mcp-01.md)).
It is hand-written JSON-RPC, works on a local `project_path`, and has filesystem,
patch and publish tools. It stays as it is. It is not mounted in the backend and none
of its tools are exposed by the gateway (`tests/test_mcp_server_mcp01.py` is unchanged
and passes).

## Decision

### SDK

| Item | Decision |
|---|---|
| Library | Official MCP Python SDK, package `mcp` |
| Version | **`mcp==2.3.0`** (released 2026-10-02; brings `mcp-types==2.3.0`) |
| Packaging | Optional extra of the backend: `pip install -e "./backend[mcp]"` (`backend/pyproject.toml`, `mcp = ["mcp ==2.3.0"]`) |
| Flag | `AG_MCP_ENABLED`, default `false` |
| API used | Low-level `mcp.server.Server` with `on_list_tools` / `on_call_tool`, and `mcp.server.streamable_http_manager.StreamableHTTPSessionManager` |

The exact pin is deliberate: 2.x changed the client and protocol eras between minor
releases, and the negotiated versions below are only verified for 2.3.0. Upgrade by
changing the pin, rerunning `backend/tests/test_mcp_*.py`, and updating this ADR.

Installed alongside 2.3.0 in the project venv: `httpx2 2.18.1`, `sse-starlette 3.0.3`,
`opentelemetry-api 1.46.2`, `pywin32 312` (Windows only). Installing it into an existing
environment without constraints let the resolver upgrade Starlette to 1.x, which
FastAPI 0.116.2 does not support. It was installed with
`starlette==0.48.0 fastapi==0.116.2` as constraints; keep those constraints, or upgrade
FastAPI deliberately in its own change.

The low-level server is used instead of the SDK's decorator-based server because the
tools come from our own registry (`backend/app/mcp/tools.py`): Pydantic input and output
models, our error mapping, and a principal that the transport provides for each
request.

### Transport

- **Streamable HTTP, stateless, JSON responses** (`stateless=True`, `json_response=True`).
  Each POST is handled by itself. There is no `Mcp-Session-Id`, so there is no session to
  hijack, and identity is established per request (ADR-002). Server-to-client requests
  (sampling, elicitation) and SSE streams are not available; no tool needs them.
- **No legacy HTTP+SSE transport and no stdio** for this gateway. Stdio stays with the
  Matrix server.
- **Mounted in the FastAPI app at `/mcp`**, not a separate service:
  `app.router.add_route("/mcp", gateway, include_in_schema=False)`. REST and MCP share
  one process, one database engine and the same services. The route accepts every
  method. The SPA catch-all answers 404 for `mcp` and `mcp/…`, so the web app is never
  served there.
- **Lifecycle:** the SDK session manager runs once per application, started by the
  FastAPI lifespan (`backend/app/main.py`, `AsyncExitStack` around
  `app.state.mcp_gateway.run()`). A request that arrives when the manager is not
  running gets `503 mcp_unavailable`.

Request path: `SecurityMiddleware` (existing local-mode Host check) →
`McpGateway` (loopback guard, local principal, per-principal rate limit) → SDK
transport (its own DNS-rebinding Host/Origin allow-list, content type check, body size
limit) → `Server` → `tools.invoke` → shared services.

### M1 transport policy (fail closed)

Until OAuth (M2) exists, `/mcp` is served **only** when `AG_AUTH_MODE=local`, and only to
requests from this machine:

| Condition | Answer |
|---|---|
| `AG_MCP_ENABLED=false` (default) | no `/mcp` route (404 from the SPA guard); the SDK is never imported |
| flag on, `AG_AUTH_MODE` is `password` or `github` | `503 mcp_unavailable` on `/mcp`; log event `mcp.refused` |
| flag on, `AG_TRUST_PROXY=true` | `503 mcp_unavailable` (a proxied request is not a local one) |
| flag on, SDK not installed | `503 mcp_unavailable` "The MCP SDK is not installed on this server."; log `mcp.sdk_missing`; the server still starts |
| request with `Forwarded`, `X-Forwarded-For`, `X-Forwarded-Host` or `X-Real-IP` | `403 mcp_local_only` |
| TCP peer not a loopback address | `403 mcp_local_only` |
| `Host` not `localhost`, `127.0.0.1`, `::1` or another loopback IP | `421 host_not_allowed` (the app's local-mode middleware may answer `400 host_not_allowed` first) |
| `Origin` present and not a loopback http(s) origin | `403 origin_not_allowed` |

"Fail closed" here means the route answers 503 rather than the server refusing to
start: a deployment that sets the flag by mistake keeps working and cannot expose
MCP. The guard is `backend/app/mcp/guard.py` and imports nothing from the SDK.

### Protocol versions

SDK 2.3.0 knows these revisions (`mcp_types.version`):

- through the `initialize` handshake: `2024-11-05`, `2025-03-26`, `2025-06-18`, `2025-11-25`;
- stateless per-request envelope: `2026-07-28`.

What was actually observed (tests `test_mcp_protocol.py`, `test_mcp_http.py`, and the
loopback smoke run `scripts/dev/mcp_smoke.py`, see [MCP_LOCAL.md](../MCP_LOCAL.md)):

| Client | Negotiated |
|---|---|
| SDK 2.3.0 `Client`, `mode="auto"` (in-process and HTTP) | `2026-07-28` |
| SDK 2.3.0 `Client`, `mode="legacy"` (in-process and HTTP) | `2025-11-25` |
| Raw JSON-RPC `initialize` offering `2025-06-18` over HTTP | server answers `2025-06-18`, no `Mcp-Session-Id` header |
| MCP Inspector, other assistants | see the compatibility matrix |

We do not claim one universal version. Clients that only speak a revision older than
`2024-11-05` are not supported by the SDK.

### Tools, results and errors

Tools (TOOL_CONTRACTS v1 subset, `backend/app/mcp/tools.py`):

| Tool | Scope | readOnly | idempotent | openWorld |
|---|---|---|---|---|
| `agent_capabilities` | none (static) | yes | yes | no |
| `agent_list_templates` | none (static) | yes | yes | no |
| `agent_get_profile` | `agents:read` | yes | yes | no |
| `agent_list_models` | `agents:read` | yes | yes | yes (only with `refresh=true`) |
| `agent_list` | `agents:read` | yes | yes | no |
| `agent_get` | `agents:read` | yes | yes | no |
| `agent_plan` | `agents:plan` | no | no | yes (model planner) |
| `agent_validate` | `agents:plan` | yes | yes | no |
| `agent_create` | `agents:write` | no | yes (idempotency key) | no |
| `agent_export` | `agents:export` | no | yes | no |

`agent_run`, `agent_run_status`, `agent_cancel_run`, `agent_update` and `agent_publish`
are **NOT IMPLEMENTED** (M3+); `agent_capabilities` lists them under `not_implemented`.
No tool deletes, reads or writes secrets, registers provider credentials, decides
runtime approvals, executes code or touches the filesystem.

- Inputs are Pydantic models with `extra="forbid"`; unknown fields such as `owner_id` or
  `approved` are rejected as `invalid_arguments` with the field name.
- Successful results carry `structuredContent` (validated by the SDK client against
  the advertised `outputSchema`) and a text fallback of at most 4,000 characters.
- Failures are tool results with `isError: true` and
  `{"error": {code, message, request_id, retryable, next_step?, details?}}`. Provider
  failures use fixed messages (`app/mcp/errors.py`); raw provider text, stack traces and
  tokens are never returned. An unknown tool name is a JSON-RPC error `-32602`.
- No silent fallback: if the chosen planner or model fails, the tool returns the error
  and no draft is stored.

### Limits

| Limit | Default | Setting |
|---|---|---|
| Request body | 256 KiB | `AG_MCP_MAX_BODY_BYTES` (4 KiB to 4 MiB) |
| Requests per principal | 120 per minute, all tools together | `AG_MCP_RATE_LIMIT_PER_MINUTE` |
| One tool call, planning included | 180 s | `AG_MCP_TOOL_TIMEOUT_SECONDS` (5 to 900) |
| Planning | the REST planner limit, shared with REST (`plan:{user}`) | existing |
| Open drafts per account | 50 | `MAX_OPEN_DRAFTS` in `services/drafts.py` |
| Draft lifetime / approval lifetime | 30 min / 10 min (never past the draft) | `AG_DRAFT_TTL_SECONDS`, `AG_DRAFT_APPROVAL_TTL_SECONDS` |
| `agent_list` page | 1 to 100, default 20 | input schema |

The rate limiter is the existing in-process limiter, so the limit is per worker
process. Cross-worker quotas are AGF-022 (M2), NOT IMPLEMENTED.

## Compatibility matrix

| Client | Version | Result |
|---|---|---|
| MCP Python SDK `Client` (in-process) | 2.3.0 | tested: `backend/tests/test_mcp_protocol.py`, `test_mcp_consent.py` |
| MCP Python SDK `Client` over Streamable HTTP (ASGI transport) | 2.3.0 | tested: `backend/tests/test_mcp_http.py` |
| MCP Python SDK `Client` over a real loopback socket (uvicorn) | 2.3.0 | run: `scripts/dev/mcp_smoke.py`, results in MCP_LOCAL.md (not part of CI) |
| MCP Inspector | 2.20.0 | **NOT RUN**: needs Node.js 22+, the environment had Node.js 20 (MCP_LOCAL.md) |
| ChatGPT, Claude (desktop and web), Claude Code, Codex | — | **NOT VERIFIED**. Remote assistants cannot connect in M1 at all: loopback only, no OAuth |

## Consequences

- One process serves REST, MCP and the web app; MCP adds no new service to deploy.
- Stateless JSON keeps horizontal scaling simple later (M2), but rules out
  server-initiated messages until a tool needs them (a later ADR).
- The flag-off path is tested to keep the SDK out of the process
  (`test_mcp_transport.py` runs a subprocess with the SDK import blocked).

## Not implemented (M2 and later)

- HTTPS at a trusted ingress, OAuth protected-resource metadata and auth challenges,
  remote clients (AGF-020/021): see ADR-002.
- Cross-worker rate limits and quotas (AGF-022); outbound network hardening (AGF-023).
- Run, status, cancel, update and publish tools (M3+).
