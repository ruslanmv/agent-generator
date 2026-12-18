# ADR-002: MCP identity, scopes and human approval

- **Status:** the M1 part (local principal, scopes, Studio approval) is implemented.
  The M2 part (OAuth for remote clients) is a **proposal, NOT IMPLEMENTED**, with open
  decisions for the maintainers.
- **Date:** 2026-12-18
- **Tasks:** AGF-003 (this ADR and the [threat model](THREAT_MODEL.md)), AGF-012, AGF-013;
  AGF-021 is M2.
- **Related:** [ADR-001 (SDK and transport)](ADR-001-mcp-sdk-transport.md),
  [TOOL_CONTRACTS.md](../TOOL_CONTRACTS.md)

## Rules that hold in every milestone

1. **Identity comes from the transport, never from tool arguments.** The gateway
   builds a `Principal(user_id, client_id, scopes, via)` (`backend/app/mcp/principal.py`)
   before any tool runs. Tool inputs reject unknown fields, so `owner_id`, `user_id`,
   service credentials, URLs or paths in arguments are refused as `invalid_arguments`.
2. **Every service call is scoped to `principal.user_id`.** A resource that belongs to
   someone else is "not found" (REST 404, MCP `*_not_found`), never "forbidden".
3. **Consent is a human action in Studio, never a tool argument.** No MCP tool
   approves anything. A boolean such as `"approved": true` is rejected as an unknown
   field.
4. **Scopes are checked per tool** (`insufficient_scope`, 403) in addition to ownership.

## Scopes

| Scope | Tools | M1 local principal |
|---|---|---|
| `agents:read` | `agent_get_profile`, `agent_list_models`, `agent_list`, `agent_get` | granted |
| `agents:plan` | `agent_plan`, `agent_validate` | granted |
| `agents:write` | `agent_create` | granted |
| `agents:export` | `agent_export` | granted |
| `agents:run` | reserved for M3 (no tool) | not granted |
| `agents:publish` | reserved for M5 (no tool) | not granted |

`agent_capabilities` and `agent_list_templates` are static metadata and need no scope.

## M1: the local principal (implemented)

`AG_AUTH_MODE=local` has one built-in user and no sign-in. When the loopback guard
(ADR-001) has accepted a request, the gateway resolves that user and uses
`Principal(user_id=<local user>, client_id="local", scopes=M1 scopes, via="local-http")`.
Any other auth mode answers `503 mcp_unavailable`, because without OAuth there is no
safe way to know which account a remote MCP client acts for.

## Human review and approval (implemented)

```
assistant ──agent_plan──▶ draft (owner, canonical spec, spec_hash, provenance, validation; 30 min)
                              │
person in Studio ── opens /review/{draft_id} ── reads tasks, tools + permission flags,
                              │                   model, warnings, hash
                              ▼
          POST /api/v1/drafts/{id}/approve {"spec_hash": "<hash shown>"}
                              │   (authenticated REST request; not reachable from a tool)
                              ▼
          approval_ref "apr_…" shown once to the person ──▶ given to the assistant
                              │
assistant ──agent_create(draft_id, approved_hash, approval_ref, idempotency_key)──▶ agent
```

- **Reference:** `apr_` + 24 random bytes (base64url). Only its SHA-256 is stored
  (`draft_approvals.ref_hash`), so it cannot be read back from the database or the API.
- **Bound to** the owner, the draft, the exact `spec_hash`, the operation
  (`agent_create`) and the policy version (`consent-v1`).
- **Expires** after 10 minutes (`AG_DRAFT_APPROVAL_TTL_SECONDS`), never later than the
  draft (30 minutes, `AG_DRAFT_TTL_SECONDS`).
- **Single use:** `agent_create` spends it with a conditional
  `UPDATE … WHERE consumed_at IS NULL`, and records the idempotency result, creates the
  agent and marks the draft consumed in the same transaction.
- **Refusals:** unknown or another user's reference → `approval_not_found`; reference for
  another draft or operation → `approval_mismatch`; spent → `approval_used`; expired →
  `approval_expired`; hash differs → `spec_hash_mismatch`; draft changed since it was
  stored → `draft_stale` (the approval is not spent); draft expired or already used →
  `draft_expired` / `draft_already_used`.
- **Invariant:** draft hash == stored version hash == `agent_get` hash ==
  `X-Agent-Spec-Hash` of the REST export (`test_mcp_consent.py`).
- **Approving again** issues a new reference; the draft can still be consumed only once.
- **Idempotency:** `idempotency_records` is unique per (owner, operation, key). The same
  key and payload replay the stored result (`replayed: true`); the same key with a
  different payload is `409 idempotency_conflict`; concurrent duplicates create one
  agent (tested with five parallel calls).

### What "human approval" means in local mode

Local mode has no sign-in, so the approve endpoint accepts any request that passes the
existing local-mode checks (loopback Host, same-origin writes). A program running on the
same machine, including a coding assistant with shell access, could call it directly.
In M1 the approval step therefore protects against a model that invents or replays
consent through MCP, not against other software on the computer. This is recorded as a
residual risk in the threat model. Options for the maintainers: require
`AG_AUTH_MODE=password` before MCP may be enabled on shared machines, or bind approvals
to a Studio session nonce that only the web page holds.

## M2 proposal: OAuth for remote MCP clients (NOT IMPLEMENTED)

Goal: ChatGPT, Claude, Codex and other remote MCP clients act for a signed-in Agent
Generator user, with the user's consent, over HTTPS.

- **Role:** the backend at `/mcp` is an OAuth 2.1 *resource server*, as in the MCP
  authorization specification.
- **Discovery:** Protected Resource Metadata (RFC 9728) at
  `/.well-known/oauth-protected-resource`, and `401` with
  `WWW-Authenticate: Bearer resource_metadata="…"` for unauthenticated calls. Anonymous
  discovery returns static metadata only.
- **Flow:** authorization code with PKCE (S256); exact redirect URI matching.
- **Tokens:** short-lived access tokens with audience bound to the canonical `/mcp`
  resource URI (RFC 8707 resource indicators); validate issuer, audience, expiry, scope
  and that the user is not disabled or revoked. Tokens are never passed through to model
  providers or other services.
- **Account linking:** explicit table mapping (issuer, subject) → internal user, created
  only after the user signs in to Agent Generator and confirms. Never link by e-mail
  alone.
- **Principal:** `Principal(user_id=<linked user>, client_id=<OAuth client id>,
  scopes=<granted scopes>, via="oauth")`. Rate limits and audit per user and per client.
- **Approval:** unchanged; the Studio approval stays a separate human action even when
  the token has `agents:write`.

### Decisions needed from the maintainers

1. **Authorization server:** (a) built into the backend, reusing existing accounts
   (password and GitHub sign-in): no new vendor, but more security-critical code to
   review; or (b) an external identity provider (for example Keycloak, Auth0, Okta,
   Entra ID): less code, but a dependency and per-deployment configuration.
2. **Client registration:** dynamic client registration (RFC 7591), client ID metadata
   documents, or pre-registered clients per assistant vendor.
3. **Local mode and MCP:** keep MCP in local mode at all on multi-user machines, or
   require password mode.
4. **Token lifetime and refresh** policy, and whether `agents:run` (M3) needs step-up
   consent.

### Required outside this repository

- A public HTTPS domain under the maintainers' control for `AG_PUBLIC_URL`, with TLS at
  a trusted ingress.
- OAuth client registrations or connector settings with each assistant vendor, using
  that domain's redirect URIs.
- If option (b): an identity provider tenant and its client configuration.

None of these exist yet, so no remote assistant can connect in v0.3.0 M1.
