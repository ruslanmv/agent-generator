# Implementation plan — Agent Generator 1.0

Ordered batches derived from [AUDIT.md](AUDIT.md). Each batch is the smallest complete
change that closes its findings, with acceptance criteria and the command that verifies it.
Progress and evidence are recorded in [STATUS.md](STATUS.md).

Guiding decisions:

1. **One backend.** `backend/app` is the authoritative application API (`/api/v1`). It
   imports the engine instead of duplicating it. The HF Space and legacy web wizard are not
   extended.
2. **One specification.** `ProjectSpec` is the only representation of an agent. The spec the
   user approves is stored verbatim as an immutable version; generation and execution read
   that version and never re-plan.
3. **One certified runtime: LangGraph.** A generated agent is a real Python project whose
   runtime is vendored inside it. The platform executes that same project in a child process.
   Other frameworks stay export-only and are labelled as such.
4. **No user-authored code is executed by the platform.** Only server-rendered artifacts from
   reviewed templates run; behaviour is driven by declarative spec data and a fixed tool
   catalogue.
5. **Nothing simulated.** Unavailable features return an explicit error and are hidden or
   labelled in the UI.

## Batches

| # | Batch | Closes | Depends on |
|---|---|---|---|
| 0 | Audit + baseline | — | — |
| 1 | Cross-platform test baseline (`.gitattributes`, fixtures, stale golden) | D-02, D-03, D-04 | 0 |
| 2 | Canonical spec: runtime profile on `ProjectSpec` | A-09 (part) | 0 |
| 3 | Agent runtime package (model client, tools, knowledge, LangGraph executor, worker protocol) | A-01, A-06, A-07, B-06 | 2 |
| 4 | Runnable project renderer (export layout, manifest, validation report) | A-07, A-10 | 3 |
| 5 | Backend installability, settings hardening, migrations | A-03, A-04, C-01, C-13 | 0 |
| 6 | Auth modes (local single-user, password, GitHub), sessions, rate limits | A-05, C-06, C-07, C-08 | 5 |
| 7 | Persistent encrypted secrets; provider connections; model gateway + diagnostics | C-03, C-09, A-06 | 5 |
| 8 | Unified `/api/v1`: plan, agents, versions, templates, capabilities | A-02, A-08, A-09, A-10 | 4, 7 |
| 9 | Execution service: durable queue, isolated worker, cancel, timeout, approvals, recovery | A-01, A-11 | 3, 8 |
| 10 | Knowledge service: upload, extraction, indexing, deletion, tenant isolation | — | 8 |
| 11 | Export and publishing; remove simulated builds and fixtures from the API | A-13, A-14, C-02, C-04 | 8 |
| 12 | Operations: readiness, metrics, analytics, retention, account deletion, quotas | A-12, D-07, D-08 | 9 |
| 13 | Frontend: typed client from OpenAPI, Create, My Agents, workspace, Templates, Activity, Settings; Simple/Developer mode; remove fixtures | B-01 … B-10 | 8–12 |
| 14 | Starter templates with acceptance tests | — | 9, 10 |
| 15 | End-to-end tests against the real stack; real-model smoke test | B-11 | 13, 14 |
| 16 | Installation and deployment: Makefile, Docker Compose, CI | A-17, D-01, D-05, D-06 | 5–12 |
| 17 | Documentation and release readiness report | A-15, A-16, C-15 | all |

## Acceptance criteria and verification

### 1 — Cross-platform baseline
- Engine suite passes on Linux and Windows; backend suite collects and passes on both.
- `pytest -q` (root) · `cd backend && pytest --no-cov -q`

### 2–4 — Spec, runtime, renderer
- New `ProjectSpec` fields are additive: existing engine tests, golden and CLI are unchanged.
- The runtime runs a multi-task spec on LangGraph against an OpenAI-compatible endpoint,
  enforces tool permissions, approvals and budgets in code, reports measured token usage and
  fails loudly on provider errors.
- A rendered project installs and runs on its own (`python -m <pkg> run "…"`), contains no
  credentials, and its manifest checksums match its files.
- `pytest tests/agent_runtime tests/test_runtime_project.py -q`

### 5–7 — Backend foundation
- `pip install -e . -e "./backend[dev]"` resolves in a clean environment.
- `AG_ENV=prod` refuses to start with the default or a short JWT secret, without a secrets
  key, with wildcard CORS, or with local auth.
- `alembic upgrade head` creates the schema on SQLite and PostgreSQL URLs; app start applies
  migrations.
- Secrets survive a restart and are unreadable without the key; values are never returned by
  list endpoints.
- `cd backend && pytest tests/test_settings.py tests/test_migrations.py tests/test_secrets.py`

### 8 — Unified API
- `POST /api/v1/agents/plan` reports which planner was used and why.
- `POST /api/v1/agents` stores exactly the submitted spec (byte-identical canonical JSON) as
  version 1 with generated files; `PATCH` with a new spec creates version 2 and leaves
  version 1 intact.
- OpenAPI schema is exported and the frontend types are generated from it.
- `cd backend && pytest tests/test_agents_api.py`

### 9 — Execution
- A run executes the stored version in a child process, streams real events, persists the
  result and usage, and ends in exactly one terminal state.
- Cancel, timeout, provider failure, tool failure and approval paths are covered by tests
  that use a scripted OpenAI-compatible test server (a test double, labelled as such).
- Interrupted runs are marked failed on restart; no run is left `running` forever.
- `cd backend && pytest tests/test_execution.py`

### 10–12 — Knowledge, export, operations
- Upload → index → retrieve → cite → delete, per-owner isolation, size and type limits.
- Export ZIP equals the stored version, contains no secret values, and the extracted project
  passes its own smoke test.
- `/readyz` fails when the database is unreachable; `/metrics` reports run counts by state.
- `cd backend && pytest tests/test_knowledge.py tests/test_export.py tests/test_ops.py`

### 13 — Frontend
- Navigation is Create · My Agents · Templates · Activity · Settings.
- Every page has loading, empty, error and success states; no fixture module is imported by a
  routed page.
- `npm run typecheck && npm run build` (in `frontend/`)

### 14–15 — Templates and end-to-end
- Each exposed template has a validated spec and an automated acceptance test.
- Playwright golden path runs against the real backend + scripted model server.
- A real-model smoke test runs when a model is reachable and is reported separately; it is
  skipped (and reported as skipped) otherwise.

### 16–17 — Delivery
- `make install`, `make start`, `make test` work; `docker compose up` brings up a healthy
  stack with persistent storage.
- `RELEASE_READINESS.md` separates verified, unverified, blocked and deferred items.
