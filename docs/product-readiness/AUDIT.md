# Repository audit — Agent Generator

Audit of branch `master` at commit `80a0d4e` (2026-12-17), performed before any change.
Every finding was verified against the code, not against the existing documentation. Paths
are relative to the repository root; `path:line` refers to the audited commit.

Severity:

- **P0** — blocks real functionality, security or a production launch.
- **P1** — required for a usable product.
- **P2** — important improvement.
- **P3** — optional / future.

What was done with each finding is tracked in [STATUS.md](STATUS.md).

## 1. Baseline (measured, before changes)

| Check | Environment | Result |
|---|---|---|
| Engine tests `pytest -q` | Linux (WSL Ubuntu 22.04, Python 3.11, clean clone) | **257 passed, 1 failed, 6 skipped** |
| Engine tests `pytest -q` | Windows 11, Python 3.11, `core.autocrlf=true` | **246 passed, 12 failed, 6 skipped** |
| Backend tests `pytest` | Linux, clean install of `backend[dev]` | **Collection error** — `ImportError: … requires … 'greenlet'` |
| Backend tests | Windows, after adding `greenlet` by hand | 56 errors — `PermissionError [WinError 32]` on the SQLite temp file |
| HF Space tests | Linux and Windows | 7 passed |
| `ruff check` (engine, backend) | Windows | clean |
| Frontend `tsc -b --noEmit` | WSL, Node 20.20 | clean |
| Frontend `vite build` | WSL | builds (487 kB JS) |
| `pip install -e ".[web]" -e "./backend[dev]"` | both | **unsatisfiable** (see A-03) |
| Public OllaBridge "free tier" `POST /v1/chat/completions` without a token | live call | **HTTP 401 `authentication_required`** |

The single Linux engine failure is `tests/golden/test_golden_bundle.py`: commit `67dc061`
changed `src/agent_generator/coder_adapters/base.py:173` without refreshing the snapshot.

## 2. Entry points

| Surface | Entry | Notes |
|---|---|---|
| CLI | `agent-generator` → `agent_generator.cli:_main` | writes a single file |
| Matrix Builder CLI | `mb` → `agent_generator.mb:app`; `agent-generator matrix …` | offline, deterministic |
| MCP server | `mb mcp serve` (`mcp_server.py`) | stdio JSON-RPC |
| SDK | `agent_generator.AgentGenerator` (`engine.py`) | Matrix engine facade |
| Engine HTTP API | `agent_generator.http.app:create_app` | `/api/v1/…` Matrix endpoints, no auth |
| Legacy web wizard | `agent_generator.wsgi:app` (`web/`) | FastAPI + HTML, no auth, global mutable settings |
| **Platform backend** | `backend/app/main.py` → `app.main:app` | FastAPI, SQLAlchemy, JWT + GitHub OAuth |
| HF Space backend | `hf/space_app/main.py` | in-memory demo API, serves the SPA |
| SPA | `frontend/src/main.tsx` | React 18 + Vite |
| Desktop / mobile | `shells/desktop` (Tauri), `shells/mobile` (Capacitor) | wrap the SPA |

Four different HTTP backends exist. Only `hf/space_app` implements the endpoints the SPA
actually calls.

## 3. Findings

### A. Execution, API contract, installation

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| A-01 | **P0** | **Agent execution is simulated.** `_run_stub()` emits three canned log lines, a canned trace and `{"output": "stub agent complete"}`, then marks the run `succeeded`. No model, tool or agent code is involved. | `backend/app/runs/engine.py:49-102` |
| A-02 | **P0** | **The SPA cannot work against the platform backend.** It calls `POST /api/plan`, `POST /api/generate`, `POST /api/test/chat`, `GET /api/ollabridge/models`, `GET /api/projects/{id}/zip`, `/api/hf/*` — none are registered in `backend/app/main.py`. `GET /api/projects` exists in both backends with incompatible schemas (`{id,prompt,framework,file_count}` vs `ProjectOut`). | `frontend/src/pages/wizard/api.ts:51,62`; `frontend/src/pages/test/api.ts:79`; `frontend/src/pages/projects/api.ts:12-17`; `backend/app/main.py:92-102`; `hf/space_app/routes/generate.py:46-50` |
| A-03 | **P0** | **The backend cannot be installed as declared.** (1) `sqlalchemy[asyncio]` needs `greenlet`, which is not a dependency → import error on a clean install. (2) `agent-generator[web]` needs `uvicorn>=0.42`/`fastapi>=0.135`; `backend` pins `uvicorn<0.34`/`fastapi<0.117` → the engine and the backend cannot share an environment. (3) The backend does not depend on the engine at all. | `backend/pyproject.toml:10-27`; `pyproject.toml:73-78` |
| A-04 | **P0** | **No database migrations.** `alembic` is a dependency but there is no `alembic.ini` or migrations directory. Tables are only created when `AG_ENV=dev` (`init_models`), so a production deployment starts with an empty database and fails on first query. The Helm chart has no migration job. | `backend/app/main.py:49-52`; `backend/app/db/session.py:54-67` |
| A-05 | **P0** | **No way to sign in without a GitHub OAuth app.** Every route requires a user; the only login path is GitHub OAuth. A fresh local install cannot be used. | `backend/app/api/auth.py:86-103`; `backend/app/security/deps.py:34-63` |
| A-06 | **P0** | **The default "free, no credentials" model no longer exists.** Code and docs assume `https://ruslanmv-ollabridge.hf.space` serves `qwen2.5:1.5b` anonymously; it returns 401. Planning silently falls back to keywords; generated agents silently return `""`. | live probe; `src/agent_generator/providers/ollabridge_provider.py:34`; `src/agent_generator/frameworks/llm_runtime.py:40-64` |
| A-07 | **P0** | **Generated code is broken while the build reports success.** CrewAI output references undefined tool names; CrewAI Flow references undefined `begin_step_N`; LangGraph reads `state["task_1"]` but writes `task_1_output` and always runs on `{"input": ""}`; a prompt containing `"` yields a `SyntaxError`; ReAct's search tool is a placeholder. No test executes generated code. | `src/agent_generator/frameworks/crewai/generator.py:61-63`; `…/crewai_flow/generator.py:70-71`; `…/langgraph/generator.py:46,54,86`; `…/react/generator.py:67-70` |
| A-08 | P1 | **Silent planner fallback.** LLM planning failures are swallowed (`except Exception: pass`) and keyword planning is returned with no indication. | `src/agent_generator/application/planning_service.py:119-120` |
| A-09 | P1 | **The approved configuration is discarded.** The wizard sends only `prompt, framework, provider, use_llm` to `/api/generate`; the server re-plans from the prompt. Hyperscaler, pattern, tools, model, agents, memory, error handling, persona and permission mode never leave the browser. The legacy web wizard does the same. | `frontend/src/pages/wizard/StepReview.tsx:43-48`; `frontend/src/pages/wizard/api.ts:43-59`; `hf/space_app/routes/generate.py:66-80`; `src/agent_generator/web/routes/api.py:164` |
| A-10 | P1 | **No versioning.** A project is one mutable row; runs do not reference the configuration or files they ran. | `backend/app/db/models/project.py`; `backend/app/db/models/run.py` |
| A-11 | P1 | **Runs are not durable.** In-process `asyncio.create_task`; events fan out through an in-memory hub. No queue, cancellation, timeout, retry, concurrency limit or restart recovery. Multi-replica deployments (Helm default: 2 replicas) lose events. | `backend/app/runs/engine.py:114-116`; `backend/app/runs/bus.py` |
| A-12 | P1 | **Readiness probe is a constant.** `/readyz` returns `ready` without touching the database. | `backend/app/api/health.py:38-49` |
| A-13 | P1 | **Docker build endpoint fakes success.** Default mode emits `[stub] building …` lines and `status: succeeded`; `remote` mode is the same stub. | `backend/app/api/builds.py:93-105,214-221` |
| A-14 | P1 | **Marketplace returns fixtures** when no hub is configured, in the same shape as live data (`downloads=1284` …). | `backend/app/api/marketplace.py:13-16,69-` |
| A-15 | P2 | Version strings disagree: `0.1.3` (`build_service.py:125`, `web/__init__.py:14`), `0.2.0` (package), `1.0.0` (HF app), `0.1.0` (backend, Helm), UI shows `v0.4.2`. | as listed |
| A-16 | P2 | `renderers/`, `tools/catalog/*.j2`, `materialization_service`, `validators/pipeline` are unused; the README describes their output as the product. | grep; `README.md:161-167` |
| A-17 | P2 | `make web` runs Flask, which is neither a dependency nor used. Root `Dockerfile` installs without the `web` extra but starts uvicorn. | `Makefile:125-126`; `Dockerfile:34-54` |

### B. Frontend: fixtures and inert controls

Full inventory in the appendix. Summary:

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| B-01 | **P0** | **Fictional data is shown as real in production builds.** Sample projects on empty *or failed* `/api/projects`; a sample project detail for any unknown id; a canned run console (tokens, traces, "sent · message_id=…"); a seed pipeline; static export/validation/"8/8 tests passing"/"gitleaks · 0 findings"; an activity feed synthesised from array indexes. None of it is gated on demo mode. | `frontend/src/pages/projects/api.ts:94-201`; `…/projects/ProjectDetail.tsx:31-112`; `frontend/src/lib/run-data.ts`; `…/pages/run/useRunConsole.ts:128-137`; `frontend/src/lib/export-data.ts`; `frontend/src/pages/History.tsx:275-335` |
| B-02 | **P0** | **Fake success screens.** MatrixHub "Published." is shown even when the request fails or no project is selected; "Delete project" only navigates away; runtime-adapter "Install" just closes the dialog; Docker shows "is live" as soon as the request is accepted; marketplace "Install" spins forever. | `frontend/src/pages/Export.tsx:35-40,89`; `…/projects/ProjectDetail.tsx:828`; `…/docker/Publish.tsx:29-30`; `…/marketplace/Detail.tsx:319-327` |
| B-03 | **P0** | **"Generate & run" never runs anything.** Both buttons call the same handler: `POST /api/generate`, then navigate. | `frontend/src/pages/wizard/review/ReviewGenerate.tsx:288-294`; `…/wizard/StepReview.tsx:36-57` |
| B-04 | P1 | **The shell shows hardcoded identity and state on every page**: project "arxiv-digest", a green `run · 13.4s` pill, version `v0.4.2`, avatar "RM — admin@selfrepair.dev". | `frontend/src/App.tsx:34`; `frontend/src/layouts/DesktopShell.tsx:153,192-219` |
| B-05 | P1 | **~60 visible controls do nothing** (no handler): Download .zip (4 places), Regenerate, Edit/Duplicate/Delete agent, Stop run, Import, Save provider, Connect provider, Re-validate, Erase data, search box, notifications … | appendix |
| B-06 | P1 | **Test chat ignores the agent.** `POST /api/test/chat` is generic model inference: `agent_id` is accepted and unused; no instructions, workflow or tools. "Stop" aborts nothing. | `hf/space_app/routes/test_chat.py:81-139`; `frontend/src/pages/Test.tsx:127-171` |
| B-07 | P1 | **Mobile is 100% mock.** `MobileGenerate` and `MobileExport` make no API calls and show a fake run and "Published." | `frontend/src/pages/mobile/MobileGenerate.tsx`; `…/MobileExport.tsx` |
| B-08 | P1 | **Settings are not saved.** All tabs except the accent colour are `useState` only; four model providers are always shown as "connected". | `frontend/src/pages/settings/*.tsx`; `…/settings/Providers.tsx:63-81` |
| B-09 | P1 | 15 `catch` sites swallow API errors and substitute fixtures or empty lists; there is no error or offline state. | appendix |
| B-10 | P2 | Nine navigation entries expose infrastructure concepts (Pipeline, Runtime, Export, Marketplace …) to first-time users; the wizard forces hyperscaler/pattern/framework choices. | `frontend/src/layouts/DesktopShell.tsx:25-35` |
| B-11 | P2 | E2E tests run against `vite preview` with **no backend**; API calls are stubbed and several assertions rely on the sample data. | `e2e/web/playwright.config.ts:6-10`; `e2e/web/tests/golden-path.spec.ts` |

### C. Security

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| C-01 | **P0** | **Insecure signing secret accepted in production.** The default `AG_JWT_SECRET` only logs a warning; the service starts and issues forgeable tokens. The same secret signs OAuth state. | `backend/app/main.py:36,46-47`; `backend/app/settings.py:76` |
| C-02 | **P0** | **Path traversal in the Docker build.** Project file paths are user-controlled (`FileIn.path`, only length-checked) and are written with `ctx / f.path`; `../../…` or an absolute path escapes the build directory. | `backend/app/api/projects.py:35-37`; `backend/app/api/builds.py:132-136` |
| C-03 | **P0** | **Secrets do not survive a restart and are not shared between replicas.** The only non-Vault backend keeps secrets in process memory under a key that is regenerated at start. The Vault backend sends the raw token and has never been exercised by a test against Vault. | `backend/app/secrets/memory.py:28-37` |
| C-04 | **P0** | **Build WebSocket is not authorised per resource.** Any authenticated user can subscribe to any `build_id` and read another tenant's build log. | `backend/app/api/builds.py:231-262` |
| C-05 | **P0** | **Unauthenticated SSRF and shared credentials in the HF and legacy web backends.** Anyone can repoint the process-wide OllaBridge URL/token (`/api/ollabridge/pair` with a caller-supplied `server_url`), publish Spaces with whoever's HF token was stored last (`/api/hf/publish`), and use the server as an open LLM proxy. | `hf/space_app/routes/ollabridge.py:71,104-128`; `hf/space_app/routes/huggingface.py:49-79,457-532`; `src/agent_generator/web/routes/api.py:241-252,293-406` |
| C-06 | P1 | **First account becomes administrator** with no further check; with OAuth configured on a public URL, whoever logs in first owns the instance. | `backend/app/security/deps.py:98-108` |
| C-07 | P1 | **No rate limiting or quotas** anywhere. | — |
| C-08 | P1 | **Refresh tokens cannot be revoked**; logout only clears the cookie. | `backend/app/api/auth.py:154-181` |
| C-09 | P1 | **`GET /api/projects/{id}/secrets/{key}` returns secret values to the browser**; the module docstring claims values never round-trip. | `backend/app/api/secrets.py:113-128` |
| C-10 | P1 | **Client IP is taken from `X-Forwarded-For` unconditionally** (audit log spoofing). | `backend/app/middleware/audit.py:113-122` |
| C-11 | P1 | **The AST "security validator" is presented as protection.** It matches literal `os.system`/`subprocess.run` names only (`from subprocess import run`, `importlib`, `check_output` pass) and is not a sandbox. User text is interpolated unescaped into generated Python. | `src/agent_generator/validators/security_validator.py:9-34`; A-07 |
| C-12 | P1 | Generated MCP wrapper: `allow_origins=["*"]` **with** credentials, unauthenticated `POST /invoke`, bound to `0.0.0.0`. | `src/agent_generator/frameworks/base.py:136-172` |
| C-13 | P2 | CORS `allow_methods=["*"]`, `allow_headers=["*"]` with credentials; no CSP on the web image. | `backend/app/main.py:81-87`; `frontend/nginx.conf:26-29` |
| C-14 | P2 | `os.environ` is mutated per request in the HF backend. | `hf/space_app/routes/plan.py:22-48` |
| C-15 | P2 | Signing, SBOM and MatrixHub publication in the engine are placeholders (`"status": "placeholder"`, dry-run returns `accepted`/`published`). README says "signed". | `src/agent_generator/artifacts/signatures.py:33-37`; `…/publishing/matrixhub.py:87-93` |
| C-16 | P2 | 0 of 91 GitHub Action references are SHA-pinned (README claims they are); no dependency or image scanning in CI. | `.github/workflows/*`; `README.md:216` |

### D. Tests, CI, operations

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| D-01 | P1 | **The engine test suite is not run in CI** (`make test` and `make type` are commented out); PyPI releases publish without tests. | `.github/workflows/ci.yml:51-58`; `release.yml` |
| D-02 | P1 | Backend tests cannot run on Windows: fixtures delete the SQLite file while the engine holds it open. | `backend/tests/conftest.py:44-52` |
| D-03 | P1 | A Windows checkout breaks the bundled standards pack: without `.gitattributes`, CRLF conversion changes file checksums (11 failures). | no `.gitattributes`; `src/agent_generator/standards/loader.py:218-224` |
| D-04 | P1 | Golden snapshot stale at HEAD (see §1). | `tests/golden/test_golden_bundle.py:50` |
| D-05 | P1 | Makefile masks failures: `ruff … || true`, `tsc … || true`. | `Makefile:192,197` |
| D-06 | P1 | No supported single-command production deployment; no app `docker-compose`; Helm chart references an image tag CI never pushes and a Secret it never creates. | `deploy/helm/agent-generator/values.yaml:16-38` |
| D-07 | P2 | No metrics endpoint (`/metrics` is scraped but not implemented); dashboards reference metrics nothing emits. | `observability/prometheus.yaml:10-13` |
| D-08 | P2 | No account or data deletion, no retention controls, no backup documentation. | — |

## 4. What can be reused

- `ProjectSpec` (`src/agent_generator/domain/project_spec.py`) — sound canonical model; needs
  runtime fields (instructions, knowledge, memory, permissions, limits).
- `planning_service.plan`, `KeywordPlanner`, `LLMPlanner`, `SpecNormalizer`, `SpecValidator` —
  reusable once the silent fallback is made explicit.
- `artifacts/` (canonical JSON, checksums) and the Matrix engine (standards, blueprints,
  control, `mb`) — deterministic, well tested, untouched by this work.
- Backend foundations: settings, async SQLAlchemy models, JWT, OAuth state signing, audit
  middleware, project/secret ownership checks, WebSocket replay protocol, structured logging,
  OpenTelemetry bootstrap.
- Frontend design system: tokens, primitives, icons, desktop/mobile shells, `useAsync`.
- Helm chart, observability stack, CI workflows (need the fixes above).

## 5. Compatibility differences between surfaces

| Capability | CLI / SDK | Platform backend | HF Space | SPA expects |
|---|---|---|---|---|
| Plan from prompt | yes (keyword; LLM optional) | **no** | yes | `/api/plan` |
| Generate | one file | **no** | yes (in-memory) | `/api/generate` |
| Persist projects | no | yes (different schema) | volatile ring buffer | HF schema |
| Run agent | no | **stub** | no | WebSocket run stream |
| Chat with agent | no | **no** | generic LLM proxy | `/api/test/chat` |
| Auth | n/a | GitHub OAuth | none | cookie |
| Secrets | env | memory / Vault | process-global | project secrets |

## Appendix — frontend inventory

**Inert controls (no handler or cosmetic only).** Wizard: Examples, Recent, Browse Matrix
Hub, Custom tool, Download .zip ×4, per-agent Edit/Tools/Duplicate/Delete, Add agent,
Concurrency. Projects: Import, Templates, Regenerate ×2, Preview files, Open in HomePilot,
Edit configuration, View setup, Save as template, star, kebab. Run: Stop, inject-message Send,
Pause (cosmetic). Test: Stop (aborts nothing), History, Inspect, Attach, Tools, four
"coming soon" quick actions. Pipeline: Test step, Sync to code, Add tool. Marketplace:
Publish, Install to project, sort. Export: Preview files, Run dry-run, Review permissions,
Dry-run first, Re-validate, five "Next" rows. Settings: Save provider, Reset, Manage/Connect
for four providers, template management, Download .csv, Request export, Erase, Auto sign-out,
Multi-device. Shell: search box, notifications, About links.

**Error-swallowing `catch` sites.** `pages/projects/api.ts:195-209`;
`pages/projects/ProjectDetail.tsx:87-88`; `pages/pipeline/usePipeline.ts:17-21`;
`lib/marketplace-api.ts:58-72`; `pages/run/useRunConsole.ts:128-137`;
`pages/wizard/useDiagnostics.ts:43-45`; `pages/wizard/StepFramework.tsx:51-53`;
`pages/test/api.ts:49-88`; `pages/settings/Providers.tsx:124-180`; `lib/auth.tsx:47-67`;
`lib/capabilities.tsx:50-53`; `pages/publish-hf/HFConfigure.tsx:72-74`;
`pages/publish-hf/PublishHF.tsx:42-46`; `pages/Export.tsx:35-40`.

**Static data modules rendered as live.** `lib/run-data.ts`, `lib/pipeline-data.ts`,
`lib/marketplace-data.ts`, `lib/export-data.ts`, `lib/settings-data.ts` (`ADMIN`, `ABOUT`),
`lib/wizard-data.ts` (`SAMPLE_AGENTS`, `NEUTRAL_TREE`, `SAMPLE_FILE_BODY`), `lib/models.ts`.
