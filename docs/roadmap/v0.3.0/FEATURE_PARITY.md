# Legacy feature parity — v0.3.0 Studio recovery

Status: PROPOSED / source audit completed at screen and API-family level;
implementation and runtime verification NOT STARTED.
This is a release requirement, not a second frontend or an optional redesign.

## Evidence and boundaries

- [Published v0.2.0](https://github.com/ruslanmv/agent-generator/tree/v0.2.0):
  legacy desktop and mobile routes and components.
- [Pre-rebuild baseline 80a0d4e](https://github.com/ruslanmv/agent-generator/tree/80a0d4e29d8f8fe1984678ba0238f794dcdc6b0f):
  last audited rich Studio source; includes later wiring beyond the v0.2.0 tag.
- [Current master 57fb3f3](https://github.com/ruslanmv/agent-generator/tree/57fb3f37f506ce8bb260a7d2cf980e76c1d77f8f):
  new real platform, recent HF access and OllaBridge changes.
- [Old frontend guide](https://github.com/ruslanmv/agent-generator/blob/80a0d4e29d8f8fe1984678ba0238f794dcdc6b0f/docs/frontend-guide.md)
  explicitly documents fail-open fixtures. Old Run, Pipeline, Projects and export
  surfaces include sample data, and Docker defaulted to stub builds.
- [Current frontend guide](https://github.com/ruslanmv/agent-generator/blob/57fb3f37f506ce8bb260a7d2cf980e76c1d77f8f/docs/frontend-guide.md)
  documents the real API, immutable specs, knowledge, approvals and run history.
- [Old routes](https://github.com/ruslanmv/agent-generator/blob/80a0d4e29d8f8fe1984678ba0238f794dcdc6b0f/frontend/src/App.tsx) /
  [desktop navigation](https://github.com/ruslanmv/agent-generator/blob/80a0d4e29d8f8fe1984678ba0238f794dcdc6b0f/frontend/src/layouts/DesktopShell.tsx) /
  [current routes](https://github.com/ruslanmv/agent-generator/blob/57fb3f37f506ce8bb260a7d2cf980e76c1d77f8f/frontend/src/App.tsx).
- [Old API client](https://github.com/ruslanmv/agent-generator/blob/80a0d4e29d8f8fe1984678ba0238f794dcdc6b0f/frontend/src/lib/endpoints.ts) /
  [current API client](https://github.com/ruslanmv/agent-generator/blob/57fb3f37f506ce8bb260a7d2cf980e76c1d77f8f/frontend/src/api/endpoints.ts) /
  [current capabilities](https://github.com/ruslanmv/agent-generator/blob/57fb3f37f506ce8bb260a7d2cf980e76c1d77f8f/backend/app/api/platform.py).
- Source audit only, not a claim that either version's desktop binary or external
  service worked. Do not copy fixture-based success, hardcoded user names,
  invented price/model counts, fake validation checks or unsupported controls.
  Reconcile the stale product-readiness STATUS.md with actual test/deploy evidence.

Interpret feature parity as recovering each legitimate workflow and intended
capability, not resurrecting obsolete implementation details or unsafe behavior.
For each ID below retain the original UX intent, implement missing functionality
or a documented equivalent, test it end-to-end, and record the real outcome.
External credentials, infrastructure or unsupported runtime adapters are explicit
blockers, not permission to fabricate success or silently drop a feature.
Release gates: all P0 workflows must pass; any deferred or unsafe legacy item
requires a named maintainer decision, visible capability/reason and follow-up
issue. A planning PR, screenshot, stub or disabled button is not completion.

## Inventory and required acceptance

Status codes: R = retained, P = partial/reduced, M = missing, L = legacy
prototype/advertised capability (not proven working). All acceptance checks below
are proposed and not yet executed. Paths refer to frontend/src unless noted.

| ID | Legacy area and source | Current assessment | Required recovery / evidence |
|---|---|---|---|
| UX-01 | DesktopShell, MobileShell, App routes, project context | P: AppShell has Create/Agents/Templates/Activity/Settings | One responsive application with full developer navigation, project switcher, global search, breadcrumbs, responsive navigation and preserved context. No separate guest HTML UI. |
| UX-02 | Generate, wizard/StepDescribe, state | P: Create prompt and review | Restore guided multi-step creation with starter prompts, editable name/description/instructions, draft save/resume, back/forward, review and generate progress; retain fast simple path. |
| UX-03 | wizard/StepFramework, lib/frameworks, hyperscalers, compatibility | P: compatibility API survives but picker removed | Real capability-driven framework selection, vendor/cloud facets and philosophy cards; validate selected combinations; no silent LangGraph substitution. |
| UX-04 | wizard/StepFramework, ModelRow, ModelAccessRow, lib/models | P: ModelPicker and Settings connections | OllaBridge preferred for new agents; Cloud pairing, discovered models, tests; OpenAI, Anthropic, watsonx, Ollama, Google, Mistral and other endpoints where verified. Explain native vs compatible adapters. Per-agent override only if runtime honors it. |
| UX-05 | lib/orchestration, PatternCard, wizard/state | P/L: explicit DAG supported, old Supervisor/ReAct chooser not exposed | Restore pattern selection (Supervisor/ReAct, pipeline/graph/brainstorm descriptions); implement actual compatible semantics or label export-only/unavailable. Agent count, task dependencies, retry/error behavior, memory, limits and model parameters round-trip through spec. |
| UX-06 | StepTools, wizard-data, PermissionCard | P: reviewed runtime tool catalogue | Search/filter categories, multi-select, per-agent assignment, typed config and credential requirements. See tool crosswalk below. |
| UX-07 | ReviewOverview, ReviewAgents, ReviewConfig, ReviewFiles, ReviewSafety, ReviewGenerate, GenerationOverlay | P: SpecEditor and review | Restore review tabs for agents/tasks, settings, files, safety and generation; real static report, exact hash, no fake output checklist; support starter/production, code/YAML/both and runtime flags where generator supports them. |
| UX-08 | Pipeline, pipeline/Canvas, Library, Inspector, usePipeline | M: workflow list/JSON only | Interactive graph from approved spec; node library, editable draft graph, pan/zoom/fit, keyboard alternative, inspect agents/tools/models/edges, add/remove/connect, validation of dangling refs/cycles; undo/redo; save new version with exact reviewed hash. Position metadata must not change semantics. |
| UX-09 | ProjectsHub, ProjectDetail, StagePill | P: My Agents and agent tabs | Project search/filter/sort, overview, agents/tasks, tools, files, setup and settings, status based on real state, duplicate/regenerate/archive/export actions; old links preserve IDs, no sample project. |
| UX-10 | FilePreviewPane, ReviewFiles, ProjectDetail | P: generated file list/dialog | Tree, search, syntax highlighting, copy/download, version diff, manifest and validation report; safe paths; generated code is read-only unless using explicit governed export/edit flow outside runtime. |
| UX-11 | Run, run/AgentSidebar, Chat, Console, TraceTree, useRunConsole | P: Chat/RunDetail/Activity/SSE | Dedicated live Run workspace, multi-agent statuses, event console, trace tree, stream/resume, input/output, model/tool usage, actual timestamps, citations, approval, stop/retry, errors and exportable redacted trace. Never fixture events. |
| UX-12 | Test, test/AgentRail, Composer, Inspector, Messages | P: Chat and backend tests | Dedicated Test Lab: choose agent/task or whole workflow where supported, test inputs, conversation reset, inspect real request/results, dry-run without external writes, assertions, saved eval cases, compare runs/versions; explicit model double for test-only mode. |
| UX-13 | History | P/R: Activity and run detail | Search/filter by agent/version/status/date, duration and measured usage, real run details/retry, trace download, pagination/retention. Preserve citations/approvals and old deep links. |
| UX-14 | Marketplace, marketplace/Browse, Detail, TypeBadge | P: MatrixHub list; current API read-only | Full Marketplace view with agents, tools and MCP servers where hub supports them, search/facets, manifest/tools/README/versions/install plan, real provenance and compatibility. Review and import/install a pinned validated artifact into owned workspace; no arbitrary code execution. |
| UX-15 | Export, export/ExportGrid, RuntimeAdapterModal | P: deterministic ZIP and platform API | Dedicated Export center with artifact choices, preview, validation, version/hash, local download and target-specific adapters. Target matrix below; unavailable targets must explain missing integration. |
| UX-16 | Export PublishCard/Header/Validation/Visibility/Published | M/P: platform API publication only; MatrixHub publish unavailable | Restore publication wizard, private/workspace/org/public visibility only where supported, signed manifest, required secrets list, consent, real result URL/revoke/rollback. Pin version. |
| UX-17 | Docker, docker/Configure, EnvSecrets, Build, Publish, Published | M: old builds API removed; ZIP Dockerfile remains | Restore Configure → Env/Secrets → Build → Publish → Published using actual isolated build executor and registry integration. Build ID/status/logs/cancel, image digest, SBOM, push confirmation and failure recovery. No Docker socket in public API or guest workspace. |
| UX-18 | projects/:id/publish/hf, publish-hf/HFConnect/Configure/Published | M/L: legacy UI/Space-specific API not current platform | Real HF connect/status/disconnect, namespace/name/visibility/SDK validation, README/license, dependencies, UI/API/MCP flags where implemented, secret configuration and explicit publish; verify remote commit/build/runtime separately. Never embed HF token. |
| UX-19 | Settings General, admin SettingsModal, AboutModal | P: account/model/usage/about, accent | Theme (light/dark/system), accent, density, language options with actual localization, default workspace, about/version/build channel, beta flags; explicit update preview rather than silent mutation of agents. |
| UX-20 | Settings Providers | P/R: real encrypted connections and diagnostics | Dedicated provider cards, preferred OllaBridge device pairing and URL, status/disconnect/reconnect, model list, diagnostics, selection and saved default for new agents; no fake connected badges or default changes to existing versions. |
| UX-21 | Settings Templates and Defaults | P/M: built-in templates, limited preferences | Manage user recipes and defaults: framework/provider/model, agent count, memory, safety mode, trace streaming, explicit opt-in auto-run after approval, MCP wrapper and output directory for local desktop only. Persist with correct scope; defaults do not rewrite existing specs. |
| UX-22 | Settings Shortcuts | M/P: verify current native shortcuts | Discoverable keyboard shortcuts for navigation, wizard, test surface, command palette, conflict detection and accessibility; native menu integration. |
| UX-23 | Settings DataControls; old backend/api/audit.py | P: account deletion/usage, internal audit | Real retention preferences/policies, telemetry and crash opt-in, explicit sharing, audit view/export/redaction and workspace export/delete; show operator-enforced policy and permissions. Never offer a switch that disables required security audit. |
| UX-24 | Desktop Tauri menu/tray/deep links/native storage, mobile shell | R/P: shells remain, not certified | Build/install/test actual desktop Windows/macOS/Linux targets as supported; local/remote setup, secure token storage, menu/tray, open/export file dialogs, deep links, offline states and updates. Mobile responsive parity and Capacitor smoke where supported. |
| UX-25 | Legacy auth/demo and current SignIn/Access | R/P: current real owner/guest, shared React entry | One login/guest design and common primitives; no duplicate frontend. Guest scoped stateless generation/download, admin protected workspace, no owner credential use. Private auth top-level in HF if needed; verify embedded/direct and no cross-role access. |
| UX-26 | Legacy compatibility and review diagnostics | P: current /api/v1/compatibility and provider tests | Visible compatibility results explain framework/provider/model/cloud/tools; separate static compatibility from live connectivity and from measured runtime verification; display errors and next steps. |
| UX-27 | Legacy HomePilot and watsonx adapter surfaces | P/L: engine/exports may exist, runtime readiness unverified | Restore target-specific configuration, manifest/permissions and install/import/export, test actual adapter with documented version. No fabricated installation state. |
| UX-28 | Current backend improvements not in old UI | R: essential non-regression | Keep real knowledge upload/search/citations, tool permissions and human approvals, immutable versions/restore, deterministic archive, durable queue/SSE, cancel/retry/quotas, auth, encrypted secrets, owned resources and API publishing. Add to visual Studio, never revert to old stubs. |
| UX-29 | Matrix Builder CLI/MCP ecosystem, new Studio opportunity | P/new | Contract panel: active batch, spec/standards, actual changed-file verification, MatrixLab evidence, repair suggestions and export reports; local mb stdio stays distinct from remote user MCP. Do not claim path-only checks are full verification. |
| UX-30 | Current guest generator / mobile and browser UX | P: limited guest access, owner-only Studio | Same components for guest creation/review/export where feasible; clear permission and availability boundary; no hidden model use, public worker access, stored secret or misleading sign-in success. Real preview and accessibility tests. |

## Framework and provider crosswalk

The old extended catalogue listed AutoGen, Strands, LangGraph, CrewAI, watsonx
Orchestrate, CrewAI Flow, ReAct and LlamaIndex; wizard-data additionally listed
Custom template. The current ProjectSpec enum supports five framework IDs:
langgraph, crewai, crewai_flow, react, watsonx_orchestrate; only LangGraph is
advertised for in-platform execution. Old wxo/crewflow IDs require explicit
normalization. Do not confuse a UI catalogue entry with a generator or runtime.

- Restore all five existing generation/export options in the wizard, with
  valid spec mapping and tests for each artifact mode. LangGraph keeps certified
  run support; additional execution requires separate runtime acceptance.
- AutoGen, Strands, LlamaIndex and Custom template: implement and test genuine
  generator adapters and constrained declarative custom recipes; or retain
  discoverable "not available" entries with an owner-approved issue until
  certified. No arbitrary Python upload or execution.
- Restore AWS/Azure/GCP/IBM/on-prem and vendor filters as compatibility metadata
  backed by tested combinations, not fabricated deployment capability.
- Providers: OllaBridge Cloud (`https://app.ollabridge.com`) is the default
  preferred provider in hosted builds and should be the first guided setup
  everywhere. Existing user-selected endpoints stay unchanged. Real pairing
  must use fresh code, server-side exchange and encrypted scoped storage.
  Preserve local Ollama on approved local deployments, managed models and BYOK.
  For Anthropic, watsonx, Google and Mistral, support verified native adapter
  or documented OpenAI-compatible endpoint only; do not assume interchangeability.
  Discovery, selected model, diagnostics and measured availability are real.
- Preserve explicit model-free rules planning; do not silently fall back after
  provider error or call admin-paid inference for a guest.

## Tool recovery crosswalk

Old wizard categories: Web, Files, Data, Comms, Multimodal, Cloud, System.
Old entries: web_search, http_request, pdf_reader, file_writer, sql_query,
vector_search, email_send, slack_post, speech_to_text, image_analyze,
cloud_storage, shell_exec. Restore search/filter and expose reviewed equivalents:
web search/fetch, indexed knowledge/read document, table description/query,
calculator, approved webhook and other current catalogue tools. Do not claim
an arbitrary external DB is equivalent to local CSV SQL, or BM25 equals vector
retrieval. Implement missing adapters with input schema, scoped credentials,
egress policy, redaction, limits, and explicit human approval for writes.
Local file output must use bounded artifact storage. Shell execution of
user-authored code remains prohibited on hosted service; any local governed
build/test runner needs separate trust boundary and explicit action. Do not
re-enable arbitrary shell or unrestricted HTTP just for visual parity.
Document per-tool availability by framework, role and deployment.

## Export and deployment target matrix

From old [export-data.ts](https://github.com/ruslanmv/agent-generator/blob/80a0d4e29d8f8fe1984678ba0238f794dcdc6b0f/frontend/src/lib/export-data.ts)
and [HF publisher](https://github.com/ruslanmv/agent-generator/blob/80a0d4e29d8f8fe1984678ba0238f794dcdc6b0f/frontend/src/pages/publish-hf/api.ts):

| Target | Current baseline / required outcome |
|---|---|
| ZIP, Python, YAML, code+YAML | Retain actual supported generator outputs; deterministic archive with spec/hash/tests/README/manifest; clean install. |
| GitHub and GitLab | Recover real repository export/push via scoped credential/OAuth, preview diff and branch, confirm write, verify commit; no tokens in source. |
| Docker/OCI and registry | Real isolated build, digest, logs, cancellation, registry push and status. Local builder opt-in; HF guest denied. |
| Hugging Face Spaces | Real HF publisher with validation, secret separation, commit/build/runtime status and rollback. Distinct from deployment of Agent Generator itself. |
| Google Colab, VS Code workspace | Generate valid notebook/workspace artifacts and verify clean open/run setup. |
| AWS S3, Azure Blob, Google Cloud Storage | Actual scoped upload where configured; artifact digest verification, no public-by-default bucket or unverified links. |
| IBM watsonx Orchestrate | Valid agent/skills export and verified compatible import; hosted execution is separate. |
| Azure AI / Microsoft | Real adapter with versioned contract and verified output/import before claiming support; old coming-soon entry was not proof. |
| HomePilot | Versioned runtime adapter, permissions/manifest/MCP configuration, verified local import or explicit unsupported status. |
| MatrixHub | Real list/detail/import/publish, provenance and pinned visibility; require credentials and actual hub receipt. |
| Platform API | Preserve current endpoint publishing and revocation; add immutable pinned versions and publication approval. |
| MCP agent wrapper | Export a real runnable wrapper for selected agent, separate from Universal Factory MCP and Matrix Builder MCP. Verify protocol and auth. |

A provider/target may require operator credentials, a remote account, build
capacity or infrastructure. Implement and verify the adapter against a
disposable test double in CI and real external integration separately. Do not
mark live integration complete on a mock. Maintain a support matrix and track
each blocked capability. No external publication without confirmation.

## Migration / navigation

Legacy `/generate`, `/projects`, `/projects/:id`, `/history`, `/marketplace`,
`/pipeline`, `/run`, `/test`, `/export`, `/docker`,
`/projects/:id/publish/hf` and mobile entry points must reach their matching
current workspace, preserve project/version/run IDs and query strings where safe,
or show a project picker/explanation. No generic redirect to Create that loses
context. Restore deep-link routing in Tauri and Capacitor. Test existing bookmarks
and upgraded persisted projects; migrations with backup, dry-run, rollback and
owner checks. Never import untrusted executable content as a runnable agent.

See [premium Studio experience](STUDIO_UX.md) and [implementation backlog](IMPLEMENTATION.md).
