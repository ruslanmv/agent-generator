# Agent Generator v0.3.0 — Universal AI Agent Factory

Status: PROPOSED — planning only; not implemented or released.
Baseline: master at 7999d26cdb8c743aac4f65948f96a740a0b4f8a0 (2026-12-17).
Owners and dates: to be assigned by maintainers.
Feature-parity audit refreshed against master 57fb3f37f506ce8bb260a7d2cf980e76c1d77f8f (2026-12-17).

**Release mandate:** restore the rich pre-rebuild desktop Studio and deliver a
premium unified UI, in addition to the remote MCP gateway. Read
[Legacy feature parity](FEATURE_PARITY.md) and [Premium Studio UX](STUDIO_UX.md).
Both are mandatory implementation tracks, not optional follow-up ideas.

**Create your own AI agents directly from your favorite AI assistant.**
Build AI agents. Own your code. Run anywhere.

## Product thesis

Make the existing Agent Generator platform accessible from external AI assistants
through a standard, authenticated Model Context Protocol (MCP) interface. ChatGPT,
Claude, Codex and other compatible clients become potential distribution channels,
not replacement runtimes. Users retain model choice, versioned specifications,
permissions, execution history and portable source code.

The first user journey is: connect account → describe an agent → review a draft →
approve creation → test a bounded run → inspect results → export source. A second
journey lists and reuses previously created agents. Publishing is a separate later
milestone with explicit confirmation and a pinned release.

Example: "Create a document assistant that answers our handbook questions with
citations, using my existing model connection. Let me review its permissions."
The assistant returns an actual draft, not a fictional created agent. The user
approves its exact hash before the platform persists it. The connector can then
request a real run and return its status, citations and a link to Studio. Knowledge
upload and credential setup remain in Studio in the initial release.

## Baseline and constraints

- Existing REST API: backend/app/api/{agents,runs,providers,platform,agent_resources,published}.py
  under /api/v1. Reuse its ownership checks, limits, encrypted secret storage,
  immutable AgentVersion records, export pipeline and execution supervisor.
- src/agent_generator/agent_runtime is the shared LangGraph runtime. Other
  frameworks remain generation/export only until separately certified.
- src/agent_generator/mcp_server.py and docs/mcp-01.md describe Matrix Builder's
  local stdio contract-driven coding loop. Preserve mb mcp serve and its tests.
  Do not expose its project_path, filesystem or patch/publish methods remotely.
- AGENTS.md is mandatory. Do not execute arbitrary user-authored code; no fake
  success, silent fallback or client-supplied identity. Never put secrets in prompts.
- The original MCP baseline predates recent HF hotfixes and shared React guest
  access/OllaBridge defaults. Build on current master; preserve two-secret owner
  setup, guest generation-only access and private authenticated Studio. Verify
  live deployment and pairing separately; no unrestricted public execution.
- Existing product-readiness STATUS.md records local tests, not independent
  production certification. Re-run the baseline and update evidence.
- ChatGPT, Claude and Codex availability and protocol support vary by client,
  plan, workspace and review requirements. No public directory approval is assumed.

## Architecture (proposed)

```mermaid
flowchart TD
    C[ChatGPT / Claude / Codex / MCP clients] -->|HTTPS Streamable HTTP| M[MCP gateway]
    C -->|OAuth authorization code + PKCE| I[Authorization server]
    I -->|Audience-bound access token| C
    M --> A[Principal, scopes, quotas, consent checks]
    A --> S[Shared platform services]
    W[React Studio / REST API] --> S
    S --> P[Planning and ProjectSpec validation]
    S --> D[(Agents, versions, drafts, runs, audit)]
    S --> R[Durable queue / isolated workers]
    R --> L[Model gateway and reviewed tools]
    S --> E[Deterministic source export]
    B[Matrix Builder local stdio] --> G[Existing generation engine and standards]
    P --> G
    E --> G
```

Prefer a Python MCP SDK integration in an optional backend package, initially
mounted at /mcp with a separate auth boundary. If the chosen SDK lifecycle or
hosting makes a separate ASGI service safer, use the same domain/service layer
through an explicitly authenticated internal interface. Record the decision
in an ADR. Avoid a second database, hand-written protocol parser, duplicate
business logic or an all-powerful service account.

REST and MCP should call the same application services with an authenticated
principal and explicit scopes. Refactor route-only orchestration in small
parity-tested changes. Keep REST schemas compatible while restoring and improving Studio; do not
directly invoke FastAPI handlers with fabricated dependency arguments. Preserve
existing migrations and version contracts. MCP is an adapter, not an engine fork.

## Milestones

| ID | Deliverable | Exit evidence |
|---|---|---|
| M0 | Baseline audit, ADRs, supported client/protocol matrix, dependency pinning, threat model | Reviewed decisions, baseline test report, feature flag off by default |
| M1 | Shared services and tool contracts, local MCP Inspector demo | Real read/plan/validate/create/export with scripted test model; REST parity; no cloud exposure |
| M2 | Remote HTTPS MCP, OAuth resource-server integration, consent and idempotency | Two isolated test accounts; OAuth and negative auth tests; reconnect and revocation proven |
| M3 | Run/status/cancel, provider selection, real model smoke, safe export downloads | End-to-end create/run/export with one real model; worker and quota failure tests; no secrets in output |
| M4 | ChatGPT plugin private preview, then Claude/Codex interoperability | Real client sessions documented per supported client; native UI optional; limitations explicit |
| M5 | Publishing with pinned versions, explicit release approval, rollout hardening | Publish/rollback/revoke evidence, PostgreSQL and isolation tests; public submission package only after release gates |

M1–M3 are the MCP technical MVP. M4 is its private-preview distribution target.
In parallel, complete U0–U5 in [Premium Studio UX](STUDIO_UX.md) and the 30-item
[feature parity matrix](FEATURE_PARITY.md). This restores the full desktop
workflow, marketplace, export/runtime, settings and supported native shells.
Do not treat connector completion as v0.3.0 release readiness. Public directory
approval is a separate external gate; all unsupported or blocked legacy features
require explicit maintainer disposition before tagging. Do not add billing or
unsafe arbitrary-code execution merely for parity.

## Product experience

The assistant can ask for missing ordinary configuration such as agent goal,
model connection or desired permissions, but never passwords or API keys. A
review card or a text response displays a real draft ID, version/spec hash,
tasks, chosen provider/model, tool grants, external side effects, warnings and
estimated/unknown cost. The review must work without client-specific UI. An
optional MCP Apps UI can be added after text-only tools pass; use standard UI
resources first and client-specific extensions only when necessary.

Users manage model credentials, documents, account recovery and settings in
Studio. A link from MCP opens the correct owned resource. No cross-account
sharing or automatic data transfer from the host chat in the initial release.
The UI shows that an external LLM may receive agent inputs or retrieved
documents. Local inference does not imply the external chat client is local.

## Proposed release gates

- Complete the UX-01 through UX-30 parity matrix and U0–U5 acceptance evidence;
  any unsupported or deferred capability needs an explicit maintainer decision
  with reason and tracking issue. Real desktop/mobile and HF browser testing is
  required; a code build or design mockup alone is insufficient.

- Protocol conformance and real Inspector connection; no dummy responses.
- One actual supported ChatGPT test connection and recorded results, plus
  client-specific verification before claiming Claude/Codex support.
- Same approved specification/hash is stored, run and exported; deterministic
  source archive for fixed engine/templates/spec and fixed included assets.
  Model output itself is not guaranteed deterministic.
- Every write is scoped, authenticated, replay-safe and attributable. Cross-user
  access, expired/revoked tokens, unapproved writes and unsafe URLs fail closed.
- Independent installation from a clean environment, database migrations,
  durable run recovery, resource limits and documented restore/rollback.
- No unresolved critical/high security findings for the intended deployment
  threat model; owner-only preview is not multi-tenant certification.
- Test records distinguish deterministic test doubles from real inference,
  client integration, Docker/DB tests and manual verification.
- Goals (not measured claims): first successful agent within 5 minutes after
  connection and model setup; at least 95% success on a defined representative
  creation/run evaluation corpus; zero unauthorized cross-user successes.
  Record denominator, environment and provider for each metric.

## References (checked 2026-12-17; recheck at implementation)

- [OpenAI MCP server development](https://developers.openai.com/plugins/build/mcp-server)
- [OpenAI authentication](https://developers.openai.com/plugins/build/auth)
- [OpenAI MCP UI quickstart](https://developers.openai.com/plugins/build/app-quickstart)
- [OpenAI submission requirements](https://developers.openai.com/plugins/deploy/submission)
- [MCP Python SDK authorization](https://py.sdk.modelcontextprotocol.io/run/authorization/)
- [MCP specification revision overview](https://blog.modelcontextprotocol.io/posts/2026-07-28/)

See [tool contracts](TOOL_CONTRACTS.md), [implementation backlog](IMPLEMENTATION.md),
[feature parity](FEATURE_PARITY.md) and [Studio UX](STUDIO_UX.md).
