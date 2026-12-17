# Implementation backlog — v0.3.0

All tasks below are NOT STARTED; update this tracker with actual status, PR links
and test evidence. Priority P0 means a blocker for the relevant milestone.
Implement in small reviewed PRs; no merge, public deployment or release without
maintainer approval. Do not bump package versions just because the roadmap is
merged. Before editing, read AGENTS.md and product-readiness docs, verify current
master and open PRs, and capture baseline engine/backend/frontend tests.

## U0–U5 — mandatory Studio recovery (parallel release track)

The [30-item parity inventory](FEATURE_PARITY.md) is the authoritative scope;
[Studio UX](STUDIO_UX.md) specifies architecture, quality and acceptance.
All tasks below are NOT STARTED. Add owner, issue/PR, status, tests, real
screenshots and blocker per UX ID. Do not mark complete based on a static screen.

- [ ] P0 U0 / AGF-060 (UX-01–30): reproduce legacy v0.2.0 and pre-rebuild baseline
  from pinned refs; inventory routes, controls and API implementation. Capture
  current desktop/mobile baseline and legacy design references. Record real vs
  fixture-only behavior, current API capabilities, migration risks and UI tests.
- [ ] P0 U1 / AGF-061 (UX-01,19,22,25,30): shared premium design tokens, single
  React access flow, desktop project-aware shell with all major destinations,
  mobile adaptive nav, keyboard/command palette, light/dark/density. Maintain
  authenticated/private routes, guest limits, and two-secret Space setup.
- [ ] P0 U2 / AGF-062 (UX-02–07,26): guided wizard, full framework/pattern/cloud
  catalogue, real diagnostics and model selector (OllaBridge preferred, others
  retained), tool browser, safety/config/review/files, generation progress and
  hash. Implement actual supported exporters and schema round-trip; track missing
  adapters and don't advertise unsupported execution.
- [ ] P0 U2 / AGF-063 (UX-08–10,28): project hub, interactive pipeline canvas,
  library and inspector, editable validated spec graph, versioning, real file
  tree/preview/diff; preserve knowledge, tools, approval and immutable versions.
- [ ] P0 U3 / AGF-064 (UX-11–13,28): live Run console, trace tree, dedicated Test
  Lab and history, bounded dry-run, generated evaluations/assertions, actual
  outputs, citations, replayable events, cancel/retry and human approvals.
- [ ] P0 U4 / AGF-065 (UX-14–16,27): marketplace details and validated import,
  export center and target adapters, MatrixHub publish and platform version-pinned
  publish; implement real backend endpoints and typed API, never mock success.
  Track each export target in the parity matrix with actual verification.
- [ ] P0 U4 / AGF-066 (UX-17–18): real isolated Docker/OCI builder and registry
  publish, HF connect/configure/validate/publish/status. External side effects
  require approval. Preserve existing HF app deployment and restrict guest.
- [ ] P0 U5 / AGF-067 (UX-19–24,26): settings/general, providers, templates,
  defaults, shortcuts, retention/data/audit, native desktop/mobile shell
  integration, local output path, project migration/deep links and upgrade tests.
- [ ] P0 U5 / AGF-068 (UX-29): integrate Matrix contract/evidence view, strict
  source/diff-based verification and sandbox verification with explicit measured
  results; no synthetic content hashes or unsafe remote filesystem access.
- [ ] P0 U5 / AGF-069 (UX-01–30): run browser visual, functional, accessibility,
  negative security, desktop installer/upgrade and HF smoke tests; complete
  capability/adapter matrix and maintainer acceptance. No unresolved regression
  or silent feature removal; blocked/deferred items need explicit approval and
  tracking issue. Reconcile STATUS.md and publish actual screenshots/results.

## M0 — foundations

- [ ] P0 AGF-001: Audit API routes, service boundaries, existing Matrix MCP and
  HF owner-preview config. Reconcile stale STATUS.md with actual deployment
  evidence; check hotfix CI and do not assume live deployment works.
- [ ] P0 AGF-002: ADR-001 Python MCP SDK/transport/lifecycle; compatibility
  matrix for tested ChatGPT, Claude, Codex and Inspector versions. Pin supported
  SDK, define optional dependency extra and flag (proposed AG_MCP_ENABLED=false).
  Record exact protocol version negotiation, not a guessed universal version.
- [ ] P0 AGF-003: ADR-002 auth provider choice, account linking, scopes and
  human review flow; threat model with trust boundaries, data flows and abuse cases.
  Identify externally required OAuth client registrations and domain ownership.
- [ ] P1 AGF-004: Document baseline installation, migrations, existing golden
  snapshots, test commands, acceptance corpus and performance measurement method.

## M1 — core tool adapter

- [ ] P0 AGF-010: Refactor only necessary route logic from backend/app/api/
  into shared services with explicit principal and limits; REST parity tests.
  Preserve Matrix SDK/CLI and mb MCP semantics; no remote filesystem tools.
- [ ] P0 AGF-011: Define validated input/output models, error mapping and
  registry in proposed backend/app/mcp/ (or ADR-selected location). Implement
  static capabilities/templates plus owned list/get and sanitized profile/models.
- [ ] P0 AGF-012: Add draft/approval/idempotency persistence and Alembic
  migrations with owner index, expiration and cleanup. Atomic writes and retry
  tests; approval generated in authenticated Studio, bound to exact payload.
- [ ] P0 AGF-013: Plan/validate/create/export from exact approved ProjectSpec.
  Test hash equality, no silent fallback, same-spec deterministic export,
  archive safety and no credentials or private knowledge by default.
- [ ] P1 AGF-014: Text-first Inspector integration test and local developer
  docs; bind loopback only. Keep remote feature disabled by default.

## M2 — authenticated remote MCP

- [ ] P0 AGF-020: Mount /mcp with the SDK's supported ASGI lifespan; enforce
  HTTPS at trusted ingress and resource metadata/auth challenges. Verify
  anonymous discovery contains only static metadata. No insecure local-mode
  remote fallback, broad CORS or bypass of prod startup checks.
- [ ] P0 AGF-021: Integrate selected OAuth authorization server; test code+PKCE
  linking, redirect validation, issuer/audience/expiry/scope and revoked users,
  credential rotation, token renewal, cross-client replay and two-account isolation.
- [ ] P0 AGF-022: Apply per-principal and per-client rate, request and output
  limits; atomic quota and idempotency checks across workers; sanitize audit events.
- [ ] P0 AGF-023: Harden outbound network controls including redirects,
  DNS rebinding and proxy behavior for model and tool traffic; restrict metadata
  and internal hosts. Complete a security review with safe, local regression
  fixtures. Public multi-tenant deployment requires stronger worker isolation.
- [ ] P1 AGF-024: Document privacy, disconnect/revoke, retention/deletion
  policies and operator deployment; no secrets in commits, logs or examples.

## M3 — actual execution and export

- [ ] P0 AGF-030: Run with expected version and exact hash; real queue entry,
  async status, paginated events and cancel. Separate transport timeout from
  run status. Never return success before persisted terminal state.
- [ ] P0 AGF-031: Enforce time/step/tool/token or cost budgets where available;
  show unknown usage rather than invented values. Test provider 401/429/timeout,
  worker loss, cancellation and pending sensitive approval. No auto-approval.
- [ ] P0 AGF-032: Safe export metadata, authenticated download, no secret
  material, deterministic bundle check and clean-interpreter run of export.
- [ ] P0 AGF-033: E2E vertical slice: choose existing connection, plan document
  assistant, review/approve, create, attach non-sensitive sample document in
  Studio, run, poll and verify answer/citation, export, run exported project.
  Scripted model in CI and separate opt-in real local/hosted model test.
- [ ] P1 AGF-034: Enforce retrieval where a template requires evidence and
  benchmark citation correctness and unsupported answers; distinguish answer
  quality from API success.

## M4 — client integrations

- [ ] P0 AGF-040: Private ChatGPT plugin connection using official docs,
  verified auth metadata, read-only account profile and scoped actions.
  Use an eligible workspace/account. Record actual client build, protocol,
  connection method, tool discovery, consent, execution, export and disconnect.
- [ ] P1 AGF-041: Verify Claude and Codex clients independently; document
  transport/auth differences, supported features and exact setup. Do not claim
  support merely from protocol compatibility.
- [ ] P1 AGF-042: Optional standard MCP Apps review UI with text fallback.
  Use real tool outputs, no static fictional results. Test mobile/desktop,
  keyboard/accessibility, errors and no secret leakage.
- [ ] P1 AGF-043: Prepare plugin package, manifest, icon, onboarding, screenshots
  from real sessions, terms/privacy/support and honest limitations. Use current
  submission spec, domain verification and test credentials only via approved
  private submission channels. No automatic public submission.

## M5 — release hardening and optional publishing

- [ ] P0 AGF-050: PostgreSQL migration/concurrency testing, distributed rate
  limits, worker lease fencing/recovery and stronger filesystem/network isolation.
  Separate owner-only preview from public shared service. Backup/restore exercise.
- [ ] P0 AGF-051: Implement explicitly pinned published versions, release
  approval, rollback and revocation. Never expose raw publication keys via MCP;
  manage credentials in Studio. Scope public invocation and cost/abuse limits.
- [ ] P0 AGF-052: Deploy independently on staging HTTPS, verify health,
  rollback, logging redaction, operational metrics and alerts, capacity and
  recovery. HF owner-preview may be used for controlled tests only, not public
  multi-user launch. Ensure existing HF deployment does not regress.
- [ ] P0 AGF-053: Release gate review, negative security test summary,
  compatibility matrix, clean install, migration instructions, docs and
  CHANGELOG; include U0–U5 and UX-01–30 release evidence. Bump v0.3.0 only
  after both MCP and Studio acceptance and maintainer approval.
- [ ] P1 AGF-054: Public plugin directory submission, subject to review and
  eligibility. Track approval separately from server implementation.

## Required test matrix

| Area | Positive proof | Negative proof |
|---|---|---|
| Protocol | discover, call, schema validation, structured/text output | malformed payload, invalid protocol, oversized request |
| Authentication | linked identity, refresh, multiple accounts | wrong issuer/audience, expiry/revocation, missing scopes, replay |
| Ownership | Alice's agent/run/export | Bob's IDs, draft, approval and artifact references denied |
| Consent | exact draft hash, one approval | modified spec, expired/used receipt, model-supplied fake approval |
| Idempotency | retry same operation returns same ID | changed body with reused key, concurrent duplicate attempts |
| Runtime | real queued→running→terminal, citations, cancel | provider down, timeout, lost worker, permission denial |
| Data | redacted errors/results, approved source export | secret leakage, injected instructions, private URLs/redirects |
| Compatibility | existing REST, Matrix/mb and frontend tests | unintended contract or golden bundle changes |
| Deployment | staged HTTPS and DB migrations, clean install | missing config fails closed, rollback/restore |
| Clients | real sessions for each claimed client | no unsupported capability advertised, no silent fallback |

Suggested test locations: backend/tests/test_mcp_*.py,
tests/test_mcp_server_mcp01.py (unchanged regression suite),
e2e/mcp/ for protocol/client integration fixtures. Use existing
scripts/dev/test.sh engine/backend/frontend/lint and regenerate frontend API
types only when REST contracts change. Add dedicated CI jobs using disposable
credentials and explicitly labeled test doubles. Live provider and real host
checks are opt-in and reported separately; skipped is not passed.

## Handoff for AI coding assistants

Read this directory, AGENTS.md and the current code. Start with AGF-001 and
AGF-060 (U0) and record baseline results, then draft ADRs before choosing
implementation dependencies. Restore the full Studio in parallel with MCP.
Do not remove original workflows to simplify the UI; recover a working equivalent
or obtain explicit maintainer disposition. Do not restore legacy fixtures. Implement one milestone at a time, small scoped commits, run
relevant tests, repair failures and update evidence. Never fabricate results or
relax security checks. If credentials, workspace eligibility or external
infrastructure block verification, mark BLOCKED and explain what the operator
must provide through secure settings (never ask for tokens in chat or commits).
Keep public deployment, package publication and directory submission gated by
explicit maintainer authorization. Deliver working code and evidence in future
implementation PRs, not just another planning report.
