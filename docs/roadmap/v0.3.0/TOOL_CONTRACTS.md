# Proposed MCP tool contract v1

Status: proposed, not a live API. Names and schemas must be validated against
the selected MCP SDK and supported client versions. All user data is OAuth
protected; public discovery may expose only static capability/tool metadata.
Do not accept an owner_id, service credential, arbitrary URL or filesystem path
from a model. Derive identity from the verified principal and enforce ownership
at the service layer. Return structured JSON plus a concise text fallback.

## Tools

REST anchors below are existing routes under /api/v1; MCP names are new.
Scopes are proposed minimum grants, not authorization implemented today.

| Tool | Main inputs | Result | Scope / behavior | REST anchor |
|---|---|---|---|---|
| agent_capabilities | none | supported runtime/frameworks, limits, tool catalog | public static metadata | GET /capabilities |
| agent_list_templates | none | template summaries | public static metadata | GET /templates |
| agent_get_profile | none | stable account ID, display name | agents:read; authenticated account selector metadata | GET /auth/session |
| agent_list_models | cursor | owned connection IDs, model choices, readiness; no keys | agents:read; read-only | GET /providers; GET /providers/{id}/models (may contact provider) |
| agent_list | cursor, limit | owned agent summaries, next cursor | agents:read; read-only | GET /agents |
| agent_get | agent_id, version? | redacted specification, version, hash, status | agents:read; read-only | GET /agents/{id}; GET /agents/{id}/versions/{number} |
| agent_plan | goal, template_id?, connection_id?, model?, planner | draft ID, spec/hash, warnings, permissions, expiry | agents:plan; stores draft and may incur inference cost | POST /agents/plan |
| agent_validate | draft_id | errors, warnings, hash, runnable flag | agents:plan; read-only | new shared validation service |
| agent_create | draft_id, approved_hash, approval_ref, idempotency_key | agent ID, immutable version, hash, Studio URL | agents:write; confirmed write | POST /agents |
| agent_run | agent_id, version, input, approval_ref, idempotency_key | run ID, actual queued status, poll hint | agents:run; confirmed write, potential cost/side effects | POST /agents/{id}/runs |
| agent_run_status | run_id, cursor? | status, bounded output, citations, measured usage, events, pending approvals | agents:read; read-only | GET /runs/{id}; GET /runs/{id}/events |
| agent_cancel_run | run_id, approval_ref, idempotency_key | actual cancellation state | agents:run; confirmed write | POST /runs/{id}/cancel |
| agent_export | agent_id, version | artifact metadata, hash, authenticated Studio link | agents:export; may record audit; no documents by default | GET /agents/{id}/export?version=N |
| agent_update (later) | agent_id, expected_version, draft_id, approved_hash, approval_ref, idempotency_key | new immutable version | agents:write; confirmed write | PATCH /agents/{id} |
| agent_publish (later) | agent_id, version, approval_ref, idempotency_key | endpoint and credential-management link | agents:publish; high-impact confirmed write | POST /agents/{id}/publish (requires pinned version enhancement) |

Do not expose deletion, account management, secrets, arbitrary code execution,
approval of sensitive runtime tool actions, provider credential registration,
or Matrix filesystem tools in the initial connector. Runtime approvals remain
in Studio and cannot be granted by model-generated arguments.

## Draft and consent lifecycle

Proposed stored Draft fields: id, owner_id, canonical spec JSON, spec_hash,
planner provenance, provider connection ID, expected agent version (for update),
validation report, created_at, expires_at, state. Draft IDs are opaque and
owner-scoped. Proposed expiry: 30 minutes. Validate model/connection and all
permissions again at execution and mutation time.

An approval record is created only by authenticated human interaction in
Studio or a separately verified host interaction mechanism; a boolean
"approved": true from a tool call is not proof of consent. Bind the record to
principal, client, operation, draft or resource, exact spec/version and input
hash, policy version, expiry and nonce. Use an authenticated review URL and
single-use receipt for the text-only MVP. Keep tokens out of URLs/logs except
short-lived opaque one-time references with appropriate protections. Confirm
destructive/external actions separately. If host UI cannot prove user approval,
redirect to Studio. Never depend on tool annotations alone.

Consume approvals and record operation/idempotency state atomically with the
mutation (or a durable transactional job/outbox). Scope idempotency keys to
principal/client/operation; same key and payload returns the prior result, changed
payload conflicts. Concurrent retries must not create duplicates or enqueue
duplicate runs. Distinguish client retry from actual user-requested run retry.

The existing REST run path currently chooses the stored/current version; add
explicit expected version support and check atomically before enqueue. Record
model connection and knowledge snapshot/provenance where needed; do not claim
fully reproducible execution merely from a spec hash. Publishing must pin
an immutable version and require a new approval to change it.

## Example response shapes (illustrative, not actual runtime results)

Plan:
```json
{
  "draft_id": "draft-example",
  "spec_hash": "sha256:<canonical-spec-hash>",
  "state": "awaiting_review",
  "runnable": true,
  "warnings": [],
  "approval_required": true,
  "review_url": "https://<configured-platform>/review/draft-example"
}
```

Run creation:
```json
{
  "run_id": "run-example",
  "agent_id": "agent-example",
  "version": 1,
  "status": "queued",
  "next_tool": "agent_run_status",
  "poll_after_seconds": 2
}
```

Errors: stable code, safe message, request_id, retryable when meaningful and
safe next step. Map authentication failures to protocol-required HTTP challenges
or tool metadata as appropriate; missing scopes to forbidden/step-up;
cross-tenant resource access to not-found. No stack traces, tokens, private
endpoints, raw provider errors or hidden document content in errors. Use
MCP structuredContent/output schemas when supported by the negotiated client;
always provide a bounded human-readable fallback.

## Protocol, identity and transport

Use the official MCP SDK; pin a tested version and document negotiated protocol
versions. Support Streamable HTTP at HTTPS /mcp; use SDK lifecycle/session
support and prefer stateless requests when compatible. Do not promise every
revision or deprecated transport; test actual clients. Local Matrix stdio stays
separate. Validate Origin/Host and prevent DNS rebinding; enforce body/time
limits and rate limiting at the edge and service. Scope any session to the
principal and never use a session identifier as authorization.

Use a standards-compliant OAuth 2.1 authorization server / existing IdP, not a
hand-rolled password grant or a browser JWT reused as a universal token. Publish
protected-resource metadata and authorization-server discovery. Authorization
code with PKCE S256, exact redirect checks, issuer/audience/resource/expiry/scope
validation, key rotation/JWKS as applicable, short access tokens, revocation
and refresh handling. Select CIMD/DCR/pre-registered clients only as supported
by the selected clients and provider; record the chosen approach. Map stable
issuer+subject to an explicitly linked internal User; never infer identity from
unverified email, username or client input. Do not pass incoming bearer tokens
to model providers. Apply current ChatGPT-specific securitySchemes,
authentication challenge and profile metadata per official docs.

Tool annotations must reflect actual behavior: plan persists a draft and may
access a model; runs can have external effects; exports may write audit records;
network tools require appropriate open-world metadata; unknown/destructive
effects are conservatively marked. No annotation is an authorization rule.
Read-only metadata calls must not silently create accounts or resources.

## Data handling and exports

Keep raw secrets exclusively in existing scoped encrypted storage. Tool results
are minimal and redacted. Treat retrieved text, tool outputs, draft instructions
and citations as untrusted content, not authority to change permissions. Never
return hidden system prompts or internal reasoning. Use current access checks
on every run/status/download request. Export pinned version source by default,
exclude knowledge and keys. Include knowledge only in a future separately
confirmed flow. MVP downloads require Studio authentication; any future
short-lived signed download must be audience/resource scoped and replay-limited.
Return user-facing URLs built from trusted configured public origin, not Host
headers or user-supplied URLs.
