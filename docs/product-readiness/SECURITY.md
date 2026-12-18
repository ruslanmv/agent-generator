# Security model

What the platform does to protect accounts, secrets and other systems, as of the v0.3.0
Studio branch (2026-12-18). Each control names where it lives or how it is tested. Nothing
here has had an independent security review. MCP-specific analysis:
[THREAT_MODEL.md](../roadmap/v0.3.0/adr/THREAT_MODEL.md).

## Principles

- **No user-authored code runs.** Agents run the reviewed runtime
  (`src/agent_generator/agent_runtime/`) from a declarative, validated specification. There
  is no code, script or plugin field to fill in.
- **Tools come only from `TOOL_CATALOG`.** Each tool declares `network`, `writes`,
  `requires_approval`, `needs_knowledge` and the credential names it needs. An agent's
  permissions are derived from those flags, never from model output.
- **Approved specifications are immutable.** Saving creates a new version (an ORM listener
  refuses updates). Runs, exports and published endpoints name a version and its spec hash.
- **No silent fallbacks.** If the chosen model or planner fails, the error is returned. The
  platform never switches to another model.

## Accounts and access

| Control | Where / evidence |
|---|---|
| Auth modes `local` (single user on this computer), `password`, `github` | `backend/app/settings.py`, `backend/app/security/` |
| Another user's resource answers 404, never 403 | ownership tests per endpoint, including test cases (`test_test_lab.py`) and drafts (`test_mcp_drafts_api.py`) |
| Account deletion removes agents, versions, runs, documents, connections, preferences, templates, test cases, drafts and approvals; audit records stay without name and IP | `api/platform.py` `delete_account`; `test_account.py`, `test_mcp_drafts_api.py` |
| Audit log is always on and records every API change (never request bodies) | `middleware/audit.py`; Settings → Audit |
| Rate limits on planning, preview and runs; per-user quotas (agents, runs per day, concurrent and queued runs) | `security/ratelimit.py`, `settings.py` |

## Secrets

| Control | Where / evidence |
|---|---|
| Provider keys are encrypted at rest (`AG_SECRETS_KEY`; backends `db`, `memory`, `vault`) and never sent back to the browser | `backend/app/secrets/` |
| Workers get the provider key on stdin; tools read their secrets from the worker environment | `services/execution.py`, `agent_runtime/worker.py` |
| Keys and webhook URLs never appear in runs, events, exports or logs | `test_execution.py::test_credentials_never_appear_in_events_or_run_records` |
| Exports and templates list secret *names* only | `services/export_formats.py`, export tests |
| Published API keys are shown once and stored as a SHA-256 hash; revocable | `api/agents.py` publishing; publish tests |

## Running agents

| Control | Where / evidence |
|---|---|
| Each run is a separate OS process with a scrubbed environment and a private temp directory; CPU, memory and file-size limits on POSIX. **Not a container or VM sandbox**; Windows has no resource limits | `services/execution.py`, capabilities `isolation` text |
| Tools that need approval wait for a person; nothing is approved automatically | runtime approvals; Run console and History |
| Dry run refuses `writes=true` tools inside the runtime, before approval and before spending the tool budget | `ToolBox.call` in `agent_runtime/tools/__init__.py`; runtime and backend tests |
| A run can be pinned to the version the page showed (`expected_version`); a stale page gets 409 and nothing starts | `api/runs.py`; `test_test_lab.py` |
| Private network addresses for model and tool URLs are refused unless allowed (`AG_ALLOW_PRIVATE_MODEL_URLS`, `AG_ALLOW_PRIVATE_TOOL_URLS`) | `settings.py`, provider tests |
| Test Lab regex assertions run in a child interpreter (`-I -S`, scrubbed environment) with a 2-second deadline | `services/regex_probe.py`; `test_test_lab.py` |
| Published endpoints run the version pinned at publication | `api/published.py`; `test_ship.py` |

## Things the platform deliberately does not do

- It does not build, push or run container images, and it never exposes a Docker socket.
  The Runtime page prepares a build context and the commands.
- It does not publish to Hugging Face, GitHub, registries or cloud storage. Those targets
  are listed as unavailable with the reason.
- It does not import into watsonx Orchestrate; the YAML and the CLI guidance are labelled
  "Not verified against a live tenant".

## MCP gateway (off by default)

| Control | Where / evidence |
|---|---|
| Served only with `AG_MCP_ENABLED=true`, `AG_AUTH_MODE=local` and `AG_TRUST_PROXY` unset; other auth modes get 503 | `backend/app/mcp/mount.py`, `guard.py`; `test_mcp_transport.py` |
| Loopback peers only, with a loopback Host, a loopback or missing Origin and no forwarding headers | `mcp/guard.py`; `mcp_smoke.py` (foreign Origin 403, forwarded 403, foreign Host 400) |
| Strict tool inputs (extra fields refused), per-tool scopes, request size, rate and time limits | `mcp/schemas.py`; body size and rate in `mcp/transport.py`; tool timeout in `mcp/tools.py`; limits in `settings.py` (`mcp_*`) |
| A model cannot create an agent without a person approving the exact hash in Studio; approvals are single-use, bound to the draft and expire (default 30 minutes). Only the reference's hash is stored | `services/drafts.py`; `test_mcp_consent.py` |
| Writes are idempotent per key; replays return the first result | `services/idempotency.py`; `test_mcp_drafts_api.py` |
| With the flag off there is no `/mcp` route and the SDK is never imported | `test_mcp_transport.py` (subprocess check) |

**Residual risk:** local mode has no sign-in, so any process on the same computer can call
the Studio approve endpoint. Approval in M1 stops a model from inventing or replaying
consent; it does not protect against other local software. Decide before enabling MCP on a
shared machine (options in [ADR-002](../roadmap/v0.3.0/adr/ADR-002-mcp-auth.md)).

## Hugging Face Space

- Guests get stateless generation and a download only: no account, database, model calls,
  network tools, uploads, publishing or execution (`hf/guest.py`).
- The owner account comes from `AG_HF_ADMIN_EMAIL` and `AG_HF_ADMIN_PASSWORD` (Space
  secrets). Until they are set, the Space is live but every platform route answers 503.
- Sign-up is off, private model and tool URLs are refused, and run quotas are low
  (`hf/Dockerfile`). Verified by `hf/smoke.sh` on 2026-12-18.

## Known gaps

- No independent security review or penetration test.
- Process isolation is not a sandbox (see above).
- Remote MCP (OAuth) is not implemented; the gateway is local-only.
- PostgreSQL, Vault and GitHub sign-in were not exercised against real services.
