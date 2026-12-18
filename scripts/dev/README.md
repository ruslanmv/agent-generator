# Developer scripts

Small, reusable helpers for working on agent-generator, by hand or with an AI coder
(Claude Code, Codex, Cursor, GitPilot…). They find the repository and the project
virtualenv themselves, and work from Git Bash on Windows as well as Linux/macOS.

| Script | What it does |
|---|---|
| `doctor.sh` | Shows which tools are available (Python packages, node/npm/docker here and inside WSL, local Ollama models). Run it first in a new session. |
| `test.sh [engine\|backend\|frontend\|hf\|lint\|real-model\|all]` | Runs the test suites without `make`. Backend output is filtered so failures are readable. Extra arguments go to pytest: `test.sh backend tests/test_ollabridge.py -x`. |
| `wsl.sh "<command>"` | Runs a command in the repository root inside WSL (Windows) or directly (Linux/macOS). Use it for npm, npx, docker and make on Windows. |
| `gen-api-types.sh` | Exports the backend's OpenAPI document to `frontend/openapi.json` and regenerates `frontend/src/api/schema.ts`. Run it after changing any backend request or response model. |
| `check_migrations.py [db-url]` | Migrates a fresh database and compares it, column by column, with the ORM models. Run from `backend/`. |
| `probe_model.py [--base-url --model]` | Checks an OpenAI-compatible endpoint: model list, chat, tool calling, streaming. API key from `AG_PROBE_KEY`. Standard library only. |
| `smoke_agent.py "question"` | Runs the reference Document Assistant against a real model and prints every runtime event. |
| `mcp_smoke.py` | Starts a temporary local server with `AG_MCP_ENABLED=true` and checks the MCP gateway over a real loopback socket with the MCP SDK client: plan, Studio approval, create, replay, export, hash equality and refusals. Needs the backend's `mcp` extra. |
| `export_project.py OUT_DIR [--spec file] [--test]` | Generates an exported project, checks determinism and manifest checksums, and optionally runs the project's own tests in an isolated interpreter. |
| `screenshots.py [--out --base-url --model]` | Starts a temporary server, creates real content through the API with a real model (default: local Ollama `qwen2.5:3b`) and saves the README/docs screenshots with Playwright. Needs `frontend/dist` and Playwright + Chromium in the venv. |
| `unused_frontend.py` | Lists frontend source files that nothing imports (starting from `src/main.tsx`). Review before deleting. |

## Typical session

```bash
bash scripts/dev/doctor.sh                 # what is installed?
bash scripts/dev/test.sh lint              # ruff, engine + backend
bash scripts/dev/test.sh backend -x        # stop at the first failure
bash scripts/dev/test.sh frontend          # tsc + vite build (through WSL on Windows)
bash scripts/dev/gen-api-types.sh          # after changing the API
(cd backend && ../.venv/Scripts/python.exe ../scripts/dev/check_migrations.py)
```

Browser end-to-end tests (`e2e/web`, Playwright) drive the real backend with the scripted
test-double model. On Windows the backend runs in the venv and Playwright runs in WSL
(mirrored networking lets WSL reach Windows' 127.0.0.1):

```bash
.venv/Scripts/python.exe e2e/web/serve.py &                       # app on :4180, test model on :9911
bash scripts/dev/wsl.sh "cd e2e/web && npm ci && npx playwright install chromium"   # once
bash scripts/dev/wsl.sh "cd e2e/web && E2E_NO_SERVER=1 npx playwright test"
```

On Linux/macOS, `cd e2e/web && E2E_PYTHON=../../.venv/bin/python npx playwright test` starts the
servers itself.

On Linux/macOS, use `.venv/bin/python` where these examples say `.venv/Scripts/python.exe`.

## Notes

- **Test doubles are labelled.** `agent_generator.testing.scripted_model.ScriptedModel` is a
  fake OpenAI-compatible server for tests. Real-model checks are `test.sh real-model`,
  `probe_model.py` and `smoke_agent.py`, and they skip or fail visibly when no model is reachable.
- **Windows shells.** Very long single commands can be refused by the shell; put them in a
  script file and run that. `wsl.exe -e` (not `--`) is used so `$variables` reach WSL's bash
  unexpanded.
- **Golden snapshot.** After an intentional change to generated output:
  `UPDATE_GOLDEN=1 .venv/Scripts/python.exe -m pytest tests/golden -q`, then review the diff.
