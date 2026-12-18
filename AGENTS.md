# Working on agent-generator

Guide for AI coders (Claude Code, Codex, Cursor, GitPilot…) and people. Read this first.
Where the product stands and what is verified: [docs/product-readiness/](docs/product-readiness).

## Map

| Path | What it is |
|---|---|
| `src/agent_generator/` | Python engine: CLI, SDK, planners, framework generators, Matrix engine, `mb` CLI |
| `src/agent_generator/agent_runtime/` | The agent runtime (LangGraph executor, model client, tools, knowledge, worker protocol). Platform workers and exported projects run this same code. |
| `src/agent_generator/application/runtime_project.py` | Builds the exported project from a `ProjectSpec` |
| `src/agent_generator/testing/scripted_model.py` | **Test double**: fake OpenAI-compatible server |
| `backend/app/` | FastAPI platform (`/api/v1`): agents, versions, runs (durable queue + supervisor + worker subprocesses), knowledge, providers, OllaBridge, publish, auth |
| `backend/app/db/migrations/` | Alembic migrations (run automatically at startup) |
| `frontend/src/` | React + TypeScript web app; `src/api/schema.ts` is generated |
| `hf/` | Hugging Face Space demo · `deploy/helm/` Kubernetes chart · `shells/` Tauri/Capacitor |

## Commands

Helpers live in [scripts/dev/](scripts/dev/README.md) and work without `make`:

```bash
bash scripts/dev/doctor.sh             # what is installed (here and in WSL)
bash scripts/dev/test.sh lint          # ruff
bash scripts/dev/test.sh engine        # engine pytest
bash scripts/dev/test.sh backend -x    # backend pytest
bash scripts/dev/test.sh frontend      # tsc + vite build
bash scripts/dev/gen-api-types.sh      # after changing a backend request/response model
bash scripts/dev/hf-smoke.sh           # Space image from the working tree + hf/smoke.sh
```

Browser checks (mobile audit, touch, performance, desktop, Hugging Face sign-in) and a
local platform launcher are listed in [scripts/dev/README.md](scripts/dev/README.md).

Python is the project venv: `.venv/Scripts/python.exe` (Windows) or `.venv/bin/python`.
On Windows, node/npm/docker/make exist only inside WSL: run them with `bash scripts/dev/wsl.sh "<command>"`.
Long one-line shell commands can be refused on Windows; write a script file and run it.

## Rules

- **Nothing simulated in the product.** No sample data or fixtures in production screens or
  API responses. Show real loading, empty and error states. Unsupported features are
  hidden or explained, not faked.
- **The approved spec is the source of truth.** Agent versions are immutable (an ORM
  listener refuses updates). Exports and runs reference a version by number and spec hash.
- **No user-authored code is executed.** Agents run the reviewed runtime from a declarative
  spec. Tools come only from `TOOL_CATALOG`, and permissions are derived from the catalogue, never from model output.
  A new tool needs permission flags, an approval decision and tests.
- **No silent fallbacks.** If the chosen model or planner fails, return the error
  (`{"error": {code, message, request_id}}` via `app.errors.ApiError`). Never switch models.
- **Ownership:** a resource that belongs to another user answers 404, never 403.
- **SQLite has one writer:** commit the request session before the secrets backend writes.
- **API contract:** never edit `frontend/src/api/schema.ts` by hand; regenerate it.
- **Tests:** label test doubles as such; a skipped test is not a pass; never weaken a
  security check to make a test pass. Backend fixtures (`client`, `alice`, `bob`, `model`,
  `supervisor`, `set_env`) are in `backend/tests/conftest.py`.
- **Generated output is deterministic.** After an intentional change, refresh the golden
  snapshot (`UPDATE_GOLDEN=1 … pytest tests/golden -q`) and review the diff.
- **Secrets** never go into code, logs, exports, test fixtures or commits.
