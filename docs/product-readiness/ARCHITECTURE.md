# Architecture

How the platform fits together on the v0.3.0 Studio branch (2026-12-18). For the
generation pipeline inside the engine, see [docs/architecture.md](../architecture.md).

## Components

```
Browser (React SPA, one build for web, HF Space and native shells)
   │  /api/v1 (JSON, SSE)                       MCP client on this computer
   ▼                                                     │  /mcp (loopback only, flag)
FastAPI platform  backend/app ──────────────────────────┘
   ├─ api/        routers: thin, validate input, check ownership, call services
   ├─ services/   the logic, shared by REST and MCP
   ├─ mcp/        gateway: transport policy, tool registry, schemas
   ├─ db/         SQLAlchemy models, Alembic migrations (run at startup)
   ├─ security/   auth, rate limits      secrets/  encrypted secret backends
   └─ supervisor ──► worker subprocesses ──► agent_runtime (same code as exports)
                                    │
Engine  src/agent_generator  ◄──────┘  planners, ProjectSpec, generators per framework,
                                       runtime project builder, Matrix engine, `mb` CLI
```

| Part | Path | Role |
|---|---|---|
| Engine | `src/agent_generator/` | `ProjectSpec`, planners (rules and model), framework generators, capability matrix, Matrix engine and `mb` CLI, the Matrix MCP server (`mcp_server.py`, separate from the platform gateway) |
| Agent runtime | `src/agent_generator/agent_runtime/` | LangGraph executor, model client, `TOOL_CATALOG`, knowledge search, worker protocol. Platform workers and exported projects run this same code |
| Platform API | `backend/app/api/` | `agents`, `agent_resources`, `studio` (frameworks, preview), `runs`, `test_cases`, `published`, `providers`, `ollabridge`, `marketplace`, `account`, `admin`, `drafts`, `platform` (capabilities, templates), `auth`, `health`; `compatibility` is deprecated |
| Services | `backend/app/services/` | `planning`, `agents`, `exports` (loads a version and options) with `export_formats` (pure, deterministic builders), `catalog` (capabilities), `drafts`, `idempotency`, `execution` (queue, supervisor, sweeps), `knowledge`, `test_lab`, `regex_probe`, `model_gateway`, `analytics` |
| MCP gateway | `backend/app/mcp/` | Off unless `AG_MCP_ENABLED`; local auth mode and loopback only; ten tools (milestone M1) that call the services above. Run, update and publish tools are not implemented yet |
| Web app | `frontend/src/` | Ten destinations (Create, Projects, Pipeline, Run, Test Lab, History, Marketplace, Export, Runtime, Settings) plus `/review/:draftId`; each a lazy route. `api/schema.ts` is generated from the backend's OpenAPI |
| HF Space | `hf/` | Image that runs the real backend (`serve.py`): Hugging Face sign-in for everyone, a private workspace per account, the owner from Space secrets as the only administrator |

## Rules the structure enforces

- **One implementation per operation.** Routers and MCP tools call the same service, so the
  REST and MCP answers match (`test_mcp_parity.py`). Example: every download, REST or MCP,
  goes through `services/exports.build_export`.
- **The approved specification is the source of truth.** A version stores the spec, its
  hash and the generated files; versions are immutable. Exports, runs and published
  endpoints name a version.
- **Pure builders.** `export_formats` and the engine's generators read no clock,
  environment or network, so output is byte-identical for the same input.
- **The browser never decides permissions.** It shows what the catalogue and the server
  report (`GET /api/v1/capabilities`, `GET /api/v1/frameworks`).

## Main flows

| Flow | Path through the system |
|---|---|
| Create | `POST /agents/plan` (chosen model or keyword rules; a failure is returned, never replaced) → the wizard edits the spec in the browser → `POST /agents/preview` generates the files with the same code as create and saves nothing → `POST /agents` stores version 1 |
| Edit | Pipeline editor, wizard or spec editor → a new version; the old one stays |
| Run | `POST /agents/{id}/runs` with `expected_version` → durable queue → supervisor → worker subprocess (provider key on stdin) → events stored and streamed (SSE) → Run console and History; a person decides approvals with `POST /runs/{id}/approvals/{approval_id}` |
| Test | Test case → an ordinary run with `kind="test"` (same queue, limits and runtime) → `test_lab.evaluate` checks the run and its events → result stored on the case |
| Export | `GET /agents/{id}/export?format=…` → `exports.build_export` → `export_formats` builder → bytes plus `X-Agent-Spec-Hash` |
| Publish | `POST /agents/{id}/publish?version=` → key shown once, version pinned → `/published/…` runs that version |
| MCP | `/mcp` → `agent_plan` stores a draft → a person approves the exact hash at `/review/:draftId` → `agent_create` with the single-use reference → `agent_export` |

## Data

Alembic chain: `0001` → `0002` → `0003_account_data` (preferences, personal templates) →
`0003_publish_pin` (pinned published version) → `0003_test_lab` (test cases, dry-run flag)
→ `0003_mcp_drafts` (drafts, approvals, idempotency records). `scripts/dev/check_migrations.py`
compares the chain with the models (20 tables).

## Tests

| Suite | Where |
|---|---|
| Engine and runtime | `tests/` (golden snapshots in `tests/golden/`) |
| Platform | `backend/tests/` (fixtures in `conftest.py`; MCP test double in `mcp_support.py`) |
| Web app units | `frontend/src/**/*.test.ts` (Vitest) |
| Browser | `e2e/web/` (Playwright against the real backend and a scripted model **test double**) |
| HF image | `hf/tests/`, `hf/smoke.sh` |
| MCP over a socket | `scripts/dev/mcp_smoke.py` |
