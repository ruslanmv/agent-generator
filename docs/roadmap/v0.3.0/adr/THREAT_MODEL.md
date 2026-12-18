# Threat model: MCP gateway (v0.3.0)

- **Date:** 2026-12-18
- **Covers:** the M1 gateway as implemented (local only) and the M2 remote design.
  Anything marked **NOT IMPLEMENTED** is design, not protection that exists today.
- **Related:** [ADR-001](ADR-001-mcp-sdk-transport.md), [ADR-002](ADR-002-mcp-auth.md)

## Assets

| Asset | Where |
|---|---|
| Agent specifications and versions (immutable, hash-addressed) | `projects`, `agent_versions` |
| Drafts, approvals, idempotency results | `agent_drafts`, `draft_approvals` (reference stored as SHA-256), `idempotency_records` |
| Model provider credentials | secrets backend; never returned by any MCP tool |
| Knowledge documents | knowledge store; not included in MCP exports |
| Audit trail | `audit_events` (MCP write tools: method `MCP`, path `/mcp/tools/<name>`) |
| The user's model quota and money | provider accounts reached by planning and `agent_list_models refresh` |

## Actors

- **The user**, in Studio (browser) and through an MCP client.
- **The MCP host application** (assistant app) and **the model**. Model output is
  untrusted: it can be wrong or prompt-injected by content it read.
- **Other software on the same computer**, including coding assistants with shell access.
- **Web sites** open in the user's browser.
- **Network attackers** who can reach the machine's network interfaces.
- **Other accounts** on a multi-user server (password or GitHub mode).

## Trust boundaries and data flows

```
 model ──▶ MCP host app ──HTTP 127.0.0.1──▶ [B1] /mcp gateway ──▶ [B2] tools adapter ──▶ shared services ──▶ DB / secrets
                                              guard, principal,      schemas, scopes,          │
                                              rate limit, SDK        timeout, error mapping     └─[B3]──▶ model provider
                                              Host/Origin/body                                          (planning, model list)
 person ──▶ browser ──HTTP──▶ [B4] Studio REST /api/v1/drafts/{id}/approve ──▶ drafts service ──▶ DB
```

- **B1, network → gateway:** loopback peer, loopback Host, loopback or absent Origin, no
  forwarding headers, local auth mode only, body limit, rate limit.
- **B2, model → services:** strict input schemas (no extra fields), scope per tool,
  principal from B1 only, fixed error texts.
- **B3, server → model providers:** the user's goal text and planning prompt leave the
  machine when the model planner is used (`agent_plan` is marked open-world).
- **B4, person → approval:** an authenticated Studio request; in local mode "authenticated"
  means "the local user" (see residual risk R1).

Flows: plan (goal → planner → draft stored), review (Studio reads the draft), approve
(Studio stores a hashed, bound reference), create (consumes the approval, creates
version 1), export (returns archive metadata; the archive itself is downloaded in Studio),
list models (stored data; contacts the provider only with `refresh=true`).

## Abuse cases

| # | Abuse case | Mitigation | Status |
|---|---|---|---|
| A1 | The model claims consent (`"approved": true`, a made-up reference) | inputs forbid extra fields; `agent_create` needs a stored approval reference from Studio | implemented, tested (`test_mcp_protocol`, `test_mcp_consent`) |
| A2 | The specification is changed after the person approved it | approval bound to the exact hash; draft re-hashed before use (`draft_stale`); created version hash must equal the draft hash | implemented, tested |
| A3 | An approval is replayed or used twice concurrently | single-use conditional update in the same transaction as creation | implemented, tested (parallel calls) |
| A4 | Retries or parallel duplicates create several agents | idempotency unique per (owner, operation, key); same payload replays, different payload conflicts | implemented, tested |
| A5 | Identity spoofing through arguments (`owner_id`, another user's ids) | principal only from the transport; owner-scoped queries; other users' resources are not found | implemented, tested (two accounts, REST and MCP) |
| A6 | A web site drives the local server (CSRF, DNS rebinding) | app local-mode Host check; gateway Host and Origin checks; SDK DNS-rebinding allow-list; the SDK requires `Content-Type: application/json`, which forces a CORS preflight that the server does not grant | Host/Origin refusals tested; the preflight behaviour follows from the SDK and browsers, not tested here |
| A7 | A remote host on the network calls `/mcp` | loopback peer required; forwarding headers refused; non-local auth modes and `AG_TRUST_PROXY` answer 503 | implemented, tested |
| A8 | Credential or private data leakage through results | no secret values in any tool; credential-looking spec values redacted in `agent_get` and the review page; exports exclude secrets and knowledge; provider errors replaced by fixed messages; no stack traces | implemented, tested (redaction, provider error text, export flags) |
| A9 | Filesystem access or code execution through MCP | no such tools; the Matrix stdio server (`project_path`, patch, publish) is not mounted; agents run only reviewed runtime code from `TOOL_CATALOG` | by design; tool list asserted in tests |
| A10 | Resource exhaustion (large bodies, floods, slow planning, draft spam) | 256 KiB body limit, 120 requests/min per principal, 180 s per tool call, planning shares the REST planner limit, 50 open drafts per account, page size ≤ 100 | body, rate and draft limits tested; timeout configured but not load-tested |
| A11 | SSRF through model connections | tools accept no URLs; only connections owned by the caller are used; `refresh` contacts only the stored connection | partial; outbound hardening (redirects, internal hosts, DNS rebinding of provider URLs) is AGF-023, NOT IMPLEMENTED |
| A12 | Silent switch to another model or planner hides a failure | planner and model errors are returned; no draft is stored on failure | implemented, tested |

## Residual risks (M1)

- **R1: local approval is not a boundary against local software.** Local mode has no
  sign-in, so any process on the machine that can reach the REST API can call the
  approve endpoint, including a coding assistant with shell access. Consent protects
  against the model inventing or replaying approval through MCP only. Options are in
  ADR-002 (require password mode, or a Studio-held approval nonce).
- **R2: other local web apps.** A page served from another `localhost` port is a
  loopback origin and passes the Origin check. The JSON content type still forces a
  preflight the server does not answer with CORS headers, so a browser should block the
  call; this relies on browser behaviour and was not tested here.
- **R3: the approval reference passes through the chat.** The person pastes it into the
  assistant, so the host application keeps it in its history. It is bound to one draft,
  hash, account and operation, works once, and expires within 10 minutes.
- **R4: rate limits are per process.** The limiter is in memory; several workers each
  allow the full rate. Cross-worker limits are AGF-022.
- **R5: read-only tools are not audited.** Only write tools (`agent_plan`,
  `agent_create`, `agent_export`) create audit events.
- **R6: REST still shows provider error detail to the owner.** REST behaviour was left
  unchanged; only MCP results use fixed messages.
- **R7: the goal text goes to the model provider** when the model planner is used. This
  is expected and visible in the tool annotations, but the user should know it.

## M2 threats (NOT IMPLEMENTED; to be mitigated before any remote access)

- Token theft or replay across clients and resources: audience-bound, short-lived
  tokens; issuer, audience, expiry and scope validation; per-client audit.
- Confused deputy and token passthrough: never forward the client's token to providers
  or other services.
- Redirect URI manipulation and authorization code interception: exact redirect
  matching, PKCE S256.
- Account linking takeover: link by (issuer, subject) after an explicit signed-in
  confirmation; never by e-mail alone.
- Insecure fallbacks: no local-mode bypass, no broad CORS, production startup checks
  kept; HTTPS only at a trusted ingress.
