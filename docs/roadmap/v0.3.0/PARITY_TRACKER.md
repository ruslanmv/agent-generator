# v0.3.0 feature-parity tracker (UX-01 … UX-30)

Living record of the Studio recovery. Each row says what exists, where, how it was
checked, and what blocks it. "Verified" means a check listed here ran and passed on the
stated date in this repository. A screenshot, a build or a disabled button is not
completion. Scope and acceptance criteria: [FEATURE_PARITY.md](FEATURE_PARITY.md),
[STUDIO_UX.md](STUDIO_UX.md).

Status: `DONE` (implemented and checked as noted) · `PARTIAL` · `NOT STARTED` ·
`BLOCKED` (needs something outside this repository; reason given) · `DEFERRED`
(needs a maintainer decision — none taken yet).

## U0 — baseline (2026-12-18, branch `feat/v0.3.0-studio` from master `57fb3f3`)

| Suite | Command | Result |
|---|---|---|
| Engine | `bash scripts/dev/test.sh engine` | 379 passed, 2 skipped (both need the separate matrix-builder checkout) |
| Backend | `bash scripts/dev/test.sh backend` | 175 passed |
| Frontend | `tsc -b --noEmit`, `vite build`, `npm run lint` (WSL) | all passed; 306.7 kB JS (93.7 kB gzip) |

Legacy reference: routes and components at `80a0d4e` were inventoried from source
(`git ls-tree 80a0d4e frontend/src`). The pre-rebuild app was not launched: its pages
read fixtures when the API fails (documented in its own `docs/frontend-guide.md`), so
legacy screenshots would show sample data rather than behaviour. Recovery follows the
intent of each legacy screen, not its fixtures.

Findings that shape the work:

- `GET /api/v1/compatibility/catalogue` still serves the legacy static model list (with
  invented prices) and its diagnostics report export targets as "available" without any
  adapter. The Studio must not present these as facts.
- Only LangGraph runs on the platform; crewai, crewai_flow, react and watsonx_orchestrate
  generate export-only projects. AutoGen, Strands, LlamaIndex and Custom have no generator.
- The legacy Docker page defaulted to stub builds; no build service exists in the current
  backend. HF publishing of generated agents has no current backend.

## Tracker

| ID | Area | Status | Where | Evidence / remaining |
|---|---|---|---|---|
| UX-01 | Shell, navigation, project context | PARTIAL | `layouts/AppShell.tsx`, `lib/navigation.ts`, `lib/project-context.tsx`, `lib/lazy-page.tsx`, `components/shell/*`, `App.tsx` | All 10 destinations in a collapsible sidebar (grouped Build/Operate/Ship), phone bottom bar + "More" sheet listing every destination, breadcrumbs with section names, searchable project switcher (selection kept per account), command palette (Ctrl/⌘ K), legacy addresses redirect keeping ids, sub-path and query. Each destination is a lazy route (entry bundle 259 kB) with a real error and Reload when its code cannot be fetched. Top bar checked at 1024 px. e2e: shell reachability (desktop + phone), palette navigation, `/agents` → `/projects`, `/activity` → `/history`. Native deep-link replay unchanged (not re-verified on a desktop build). |
| UX-02 | Guided creation wizard | DONE (pending merge review) | `pages/create/{CreatePage,draft,FrameworkStep,TeamStep,ToolsStep,SafetyStep,ReviewStep}.tsx`, `lib/spec-structure.ts` | Describe → Framework → Agents & tasks → Tools & memory → Safety & limits → Review → Create. Fast path (describe → review → create) kept. Draft survives reload (session storage). e2e `guided creation…` (desktop + phone); Vitest `spec-structure.test.ts` (12). Preferences-based defaults wait for the settings track. |
| UX-03 | Framework / cloud selection | DONE (pending merge review) | `backend/app/api/studio.py` `GET /api/v1/frameworks`, `pages/create/FrameworkStep.tsx` | 9 frameworks from the engine's own tables: LangGraph runs here; CrewAI, CrewAI Flow, ReAct, watsonx Orchestrate export only; AutoGen, AWS Strands, LlamaIndex, Custom shown as not available (disabled, with reason). Deployment target is metadata only and says so. MCP wrapper offered only where an export generator emits one (the runnable project has none). `tests/test_studio.py`. |
| UX-04 | Provider and model selection | PARTIAL | `components/ModelPicker.tsx`, `pages/settings/ModelSettings.tsx` | Existing OllaBridge-first picker retained. |
| UX-05 | Orchestration patterns | DONE (pending merge review) | `lib/spec-structure.ts`, `FrameworkStep.tsx` | Single, sequential and parallel-then-merge rewrite `depends_on` (what the LangGraph runtime executes). Supervisor and group chat are listed as not implemented, with reasons. Dependencies only on earlier steps, so no cycles. |
| UX-06 | Tool browser | PARTIAL | `components/spec/SpecEditor.tsx`, `pages/create/{ToolsStep,TeamStep,SafetyStep}.tsx` | Catalogue checklist, per-agent tool assignment, approvals (incl. "ask before every tool use"), memory and document settings. Marketplace tool browser belongs to the settings/marketplace track. |
| UX-07 | Review tabs, files, hash | DONE (pending merge review) | `POST /api/v1/agents/preview`, `pages/create/ReviewStep.tsx` | Overview / Files / Checks / Specification. Preview is generated by the same code as create and saves nothing; test proves its hash and files equal version 1's. Validation errors returned, not hidden. Syntax highlighting to come from the shared file explorer (ship track). |
| UX-08 | Pipeline canvas | DONE (pending merge review) | `pages/pipeline/*`, `lib/graph/*`, `lib/spec-edit.ts` | Interactive editor derived from the canonical ProjectSpec: graph and list views, add/remove/connect steps (earlier steps only, no cycles), per-step role, task and tools, review diff and save as a new immutable version. Opens at a readable zoom (≥ 70 %); phones open in the list view. e2e: add a step in the list view and save version 2 (desktop + Pixel 5). |
| UX-09 | Projects hub and workspace | PARTIAL | `pages/agents/AgentsPage.tsx`, `pages/agent/*` | New Overview tab (readiness, permissions, version evidence with full spec hash, validation report, recent runs, next steps); Files and Versions tabs. Hub: search, status filter (runs here / export only / needs a model / published), framework filter, sort, grid or list view; filters in the URL. Last-run status per project not shown yet (needs a list-level field). |
| UX-10 | File explorer | DONE (pending merge review) | `components/files/{FileExplorer,CodeView,DiffView,VersionCompare}.tsx`, `lib/{diff,highlight,files}.ts`, `pages/agent/{FilesTab,VersionsTab}.tsx` | Tree, path filter, content search, highlighted code with line numbers, copy and single-file download, SHA-256 in Developer mode, large-file guard, `?version=`. Compare any two versions: files added/removed/changed by hash, unified diff (bounded Myers, marked approximate at the bound), spec JSON diff, .diff download. Vitest (diff 9, highlight 10). Screenshots desktop/phone × light/dark reviewed. |
| UX-11 | Run console | DONE (pending merge review) | `pages/run/RunPage.tsx`, `components/run/*`, `api/operate.ts`, `lib/trace.ts` | Tasks with live status, recent runs, composer (single run or conversation, Ctrl/⌘+Enter), event console with approvals (Allow/Deny via `runs.decide`, never automatic), trace tree, run summary, cancel/retry/continue, trace download as served. Runs send `expected_version`; a stale page gets 409 `version_mismatch` and nothing starts. Unreported usage shows "not measured". Dry run (`writes=true` tools refused in the runtime before approval) only when the spec has such a tool. |
| UX-12 | Test Lab | DONE (pending merge review) | `backend/app/api/test_cases.py`, `services/test_lab.py`, `services/regex_probe.py`, `pages/test/*`, `lib/test-lab.ts` | Server-side test cases (CRUD, 404 for other owners, limits), 11 assertion types, regex matched in a sandboxed child process with a 2 s deadline, each case a real `test` run then evaluated with evidence; run all with progress and stop; older versions; deterministic suggestions labelled as not model-generated; compare two runs. `tests/test_test_lab.py` 27 passed. |
| UX-13 | History | DONE (pending merge review) | `pages/activity/{ActivityPage,RunDetailPage}.tsx`, `api/runs.py` | Server-side filters `q`/`kind`/`since`/`until`/`version` (+ agent/status), kept in the address; table with measured tokens and tool calls; run details with trace tree, approvals, sources, dry-run notice, run again, open in Run console. `/activity` still redirects. `tests/test_runs_history.py` 7 passed. |
| UX-14 | Marketplace | PARTIAL | `pages/marketplace/*`, `api/marketplace.ts` | Tabs Templates (search, category), Tools (catalogue with permission filters), MatrixHub ("not connected" when no hub is configured), MCP servers (empty state: no catalogue without a hub; connecting outside MCP servers to agents is not available). BLOCKED: MatrixHub import and an MCP server catalogue need a connected hub. |
| UX-15 | Export center | DONE (pending merge review) | `pages/export/*`, `backend/app/services/exports.py`, `GET /agents/{id}/export/formats` | Version picker, artifact summary, file preview, validation report; ZIP / VS Code / Colab / HF Space downloads built deterministically (byte-identical, size-bounded) with the spec hash header checked after download; HTTP wrapper toggle saves a new version (export-only frameworks). `artifact_mode` and `serve_api` are shown read-only because no generator here reads them. Target matrix with reasons. `tests/test_ship.py` 16 passed. |
| UX-16 | Publication wizard | DONE (pending merge review) | `pages/export/ApiPublishWizard.tsx`, `api/agents.py`, `api/published.py`, migration `0003_publish_pin` | Checklist, explicit consent, key shown once, curl, republish and revoke with confirmation. Publishing pins a version: later edits do not change what the endpoint runs; rows published earlier report `pinned=false`. |
| UX-17 | Docker / OCI runtime | PARTIAL | `pages/runtime/RuntimePage.tsx` | Five-step workspace (Configure, Environment & secrets, Build, Publish, Published) from the real Dockerfile; secret names only; verified build-context download and the docker commands. BLOCKED by design: building or pushing from this server (no isolated build service, no registry connection, never a Docker socket). |
| UX-18 | Hugging Face publishing | PARTIAL | `pages/export/HuggingFaceWizard.tsx` | `?target=huggingface` wizard: naming checks, private by default, Docker SDK, licence, secret names, git commands; says it publishes the generated agent, not Agent Generator. BLOCKED: the Space bundle for current projects (runnable projects are command-line programs with no HTTP port; export-only projects have no Dockerfile), and publishing from here (no Hugging Face connection or token storage). |
| UX-19 | General settings | PARTIAL | `pages/settings/GeneralSettings.tsx`, `lib/prefs.tsx`, `lib/appearance.ts`, `styles/*` | Light/dark/system theme, accent (dark-tuned tints), comfortable/compact density, sidebar, mode — applied before first paint, all surfaces themed through one token layer. Language: English only, stated (no fake selector). |
| UX-20 | Provider settings | PARTIAL | `pages/settings/ModelSettings.tsx`, `backend/app/api/ollabridge.py` | Real connections and diagnostics. OllaBridge on this computer connects and runs agents against a real gateway (local trust); pairing and key modes, and OllaBridge Cloud, are covered by test doubles only. |
| UX-21 | Templates and defaults | DONE (pending merge review) | `pages/settings/{DefaultsSettings,TemplatesSettings}.tsx`, `lib/new-agent-defaults.ts`, `api/account.py`, `pages/create/CreatePage.tsx` | Personal templates; new-agent defaults (connection, model, planner, framework, limits, memory, passages) stored per account and applied by Create to new drafts only, never to existing agents; the review names what they changed. e2e: defaults reach a new agent (desktop + Pixel 5). |
| UX-22 | Shortcuts | PARTIAL | `lib/shortcuts.ts`, `pages/settings/ShortcutsSettings.tsx` | Registry drives handlers, help dialog (?) and Settings; Ctrl/⌘ K/B/., "G then key" navigation (can be switched off), never fires while typing. Native menu integration pending. |
| UX-23 | Data controls, audit | DONE (pending merge review) | `pages/settings/{DataSettings,AuditSettings}.tsx`, `api/account.py`, `api/admin.py` | Usage and limits, workspace export (JSON, no secret values), privacy controls, account deletion that also removes preferences, templates and test cases; audit log with account/path/method/result filters and JSON/CSV download. `tests/test_account.py` passed. |
| UX-24 | Native shells | NOT STARTED | `shells/` | Not built or run in this work. |
| UX-25 | Unified login / guest | DONE (pending merge review) | `pages/SignIn.tsx`, `pages/Access.tsx`, `backend/app/api/auth.py`, `backend/app/security/hf_oauth.py` | One sign-in page for every way in. The guest builder is replaced by "Continue with Hugging Face": every visitor gets a private Studio workspace (OpenID Connect + PKCE); the owner signs in with email; inside the Space frame, links open the Studio in its own tab. Backend tests with a test-double provider, `scripts/dev/hf_signin_check.py` 20/20. A real Hugging Face sign-in is not yet completed. |
| UX-26 | Compatibility diagnostics | PARTIAL | `studio.py` `static_checks`, `api/compatibility.py` | Review → Checks shows engine-derived checks (framework, artifact format, MCP wrapper, tools, per-agent model overrides the runtime ignores). Legacy `/api/v1/compatibility/*` now marked deprecated (OpenAPI flag, `Deprecation` and `Link` headers); **removing it, or its static model list, needs maintainer approval.** |
| UX-27 | HomePilot / watsonx adapters | PARTIAL | `pages/export/WatsonxSection.tsx`, `api/platform.py` targets | watsonx Orchestrate: agent YAML with copy/download and `orchestrate agents import` guidance labelled "Not verified against a live tenant". BLOCKED: import (never verified against a tenant), HomePilot and Azure AI (no adapter); all listed as unavailable with reasons. |
| UX-28 | Backend non-regression | DONE (pending merge review) | — | Backend suite 325 passed after all four track merges (175 at baseline, none removed); knowledge, citations, approvals, versions, queue/SSE and auth tests unchanged and passing; e2e golden paths pass on the merged branch. |
| UX-29 | Matrix contract panel | PARTIAL | `control/submission.py` `scan_changed`, `control/snapshot.py` `change_set_hash`, `mb.py`, `mcp_server.py` | Strict verification done: `mb check <files>` and `matrix_check` read real content (path-only checks no longer pass for content rules; a private-key marker is caught), hash content not names (`hash_scope` recorded), refuse paths outside the workspace; `matrix_commit` refuses unchecked batches and files edited after the check. Tests: `test_mb_cli_l1.py`, `test_mcp_server_mcp01.py`. **Studio panel not built:** the Matrix workspace is a local filesystem; showing it in the web app needs a local-only (loopback/desktop) surface, which must not be exposed remotely. |
| UX-30 | Guest / mobile UX | PARTIAL | | Phone layouts (390 px) checked by screenshots for every destination, Run console, Test Lab, History, Export, Runtime, Settings, Marketplace and the draft review page; fixed overlapping columns (Run console, run details) and squeezed headers found that way. e2e runs every test on Pixel 5. The sign-in page is checked at phone size by `scripts/dev/hf_signin_check.py`; the guest builder was removed (2026-12-18). |

## MCP gateway (M0–M5)

Branch work from `track/mcp`, merged into `feat/v0.3.0-studio`. Design and limits:
[adr/ADR-001-mcp-sdk-transport.md](adr/ADR-001-mcp-sdk-transport.md),
[adr/ADR-002-mcp-auth.md](adr/ADR-002-mcp-auth.md), [adr/THREAT_MODEL.md](adr/THREAT_MODEL.md),
[MCP_LOCAL.md](MCP_LOCAL.md).

| ID | Item | Status | Evidence / remaining |
|---|---|---|---|
| AGF-001 | Service boundaries | PARTIAL | Planning, export, catalogue and listing moved into `backend/app/services/*`; REST and MCP call the same code (after the merge also every export format and the full capabilities). HF owner-preview config not audited. |
| AGF-002 | SDK and transport ADR | DONE | `mcp==2.3.0` as the optional `mcp` extra, flag `AG_MCP_ENABLED`, stateless Streamable HTTP at `/mcp`. Client compatibility (ChatGPT, Claude, Claude Code, Codex) NOT VERIFIED. |
| AGF-003 | Auth and consent design | DONE (design) | Scopes, approval flow, local-mode caveat. OAuth (M2) NOT IMPLEMENTED; needs maintainer decisions and outside registrations. |
| AGF-010 | REST/MCP parity | DONE | `tests/test_mcp_parity.py`: same results for the same principal (capabilities incl. framework honesty fields, templates, agents, export hash). |
| AGF-011 | v1 tool subset | DONE | Ten tools with strict inputs, output schemas, safe errors, per-tool scopes. Run, status, cancel, update and publish NOT IMPLEMENTED (listed as such by the gateway). |
| AGF-012 | Drafts, approvals, idempotency | DONE | Single-use, hash-bound, expiring approvals (only the reference's hash stored); idempotent replay; hourly cleanup; removed with the account. |
| AGF-013 | Hash equality and determinism | DONE | Draft = created version = MCP export = REST `X-Agent-Spec-Hash`; checked by tests and by `scripts/dev/mcp_smoke.py` (8/8 on the merged branch, 2026-12-18). |
| AGF-014 | Local docs and inspector | PARTIAL | `MCP_LOCAL.md` and the loopback smoke script. MCP Inspector not run (needs Node.js 22; WSL has 20). |
| AGF-020 | Remote ingress | BLOCKED | `/mcp` refuses non-loopback peers, forwarded requests, foreign Host/Origin and any auth mode but `local`. HTTPS ingress, resource metadata and auth challenges need M2 (OAuth). |
| M3–M5 | Execution, client integrations, release hardening | NOT STARTED | Depend on M2. |

Residual risk to decide before MCP is used on a shared machine: local mode has no sign-in,
so any local process can call the Studio approve endpoint. In M1 approval only stops a
model from inventing or replaying consent through MCP (ADR-002 lists the options).

## Verification log

| Date | Check | Result |
|---|---|---|
| 2026-12-18 | Frontend typecheck, lint (0 warnings), production build after U1 shell | passed; 351.0 kB JS (106.0 kB gzip) |
| 2026-12-18 | `e2e/web` (real backend, scripted model test double), chromium 1440×900 + Pixel 5 | 7 passed, 1 skipped (palette keyboard test is desktop-only) |
| 2026-12-18 | `scripts/dev/studio_screens.py` desktop/phone × light/dark | reviewed; fixed settings rows overflowing at 390 px |
| 2026-12-18 | `tests/test_studio.py` + `tests/test_compatibility.py` | 19 passed |
| 2026-12-18 | Frontend tsc, eslint (0 warnings), Vitest (2 files, 15 tests), vite build after the wizard | passed; 379.0 kB JS (114.1 kB gzip) |
| 2026-12-18 | `e2e/web` after the wizard, chromium 1440×900 + Pixel 5 | 9 passed, 1 skipped (palette keyboard test is desktop-only) |
| 2026-12-18 | Engine suite after strict Matrix verification | 385 passed, 2 skipped (both need the separate matrix-builder checkout) |
| 2026-12-18 | Wizard screenshots, every step at desktop/tablet/phone, light + dark (Playwright on the real server) | reviewed; fixed dark-mode contrast of the selected file and kept the current step in view on phone |
| 2026-12-18 | Merges of track/pipeline, settings-market, ship, operate, mcp (migrations re-chained 0002 → 0003_account_data → 0003_publish_pin → 0003_test_lab → 0003_mcp_drafts) | `check_migrations.py`: 20 tables, OK |
| 2026-12-18 | Backend suite after all merges | 325 passed, 0 skipped |
| 2026-12-18 | Engine suite after all merges | 390 passed, 2 skipped (both need the separate matrix-builder checkout) |
| 2026-12-18 | Frontend tsc, eslint (0 warnings), Vitest (16 files, 148 tests), vite build | passed; entry 259 kB JS (82.9 kB gzip) after route splitting |
| 2026-12-18 | `e2e/web`, chromium 1440×900 + Pixel 5, twice in a row on one server | 15 passed, 1 skipped (palette keyboard test is desktop-only) |
| 2026-12-18 | `scripts/dev/mcp_smoke.py` (real uvicorn on loopback, MCP SDK client) | 8/8 checks |
| 2026-12-18 | Screenshots of Ship, Operate, Settings, Marketplace and draft review screens, desktop/laptop/tablet/phone, light + dark | reviewed; fixed overlapping Run console and run-details columns, squeezed headers, top-bar overlap at 1024 px, lowercase breadcrumbs |
| 2026-12-18 | `hf/tests` | 7 passed |
