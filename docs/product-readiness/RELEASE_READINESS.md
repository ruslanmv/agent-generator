# Release readiness — v0.3.0 Studio branch

Assessed 2026-12-18 on branch `feat/v0.3.0-studio` at `1fc0870` (55 commits on top of
master `57fb3f3`; the readiness documents are committed on top). Nothing on this branch has been pushed, merged, deployed, published
or tagged. Feature-by-feature evidence: [PARITY_TRACKER.md](../roadmap/v0.3.0/PARITY_TRACKER.md).

## Verdict

**Not ready to release.** The branch is ready for maintainer review. Several release gates
from the [v0.3.0 roadmap](../roadmap/v0.3.0/README.md#proposed-release-gates) are not met
(see below), and some decisions only the maintainers can take are still open.

## What the branch contains

| Track | Contents | Tracker |
|---|---|---|
| Studio shell | Ten destinations, project context, command palette, breadcrumbs, lazy routes, responsive layouts | UX-01 |
| Create | Guided wizard (framework and structure, agents and tasks, tools and memory, safety and limits, review with generated files and checks) and the account's new-agent defaults | UX-02, 03, 05, 07, 21 |
| Projects and Pipeline | Hub filters, sort and list view; interactive pipeline editor that saves a new immutable version | UX-08, 09 |
| Operate | Run console, Test Lab with server-side cases and assertions, History with server-side filters, dry runs | UX-11, 12, 13 |
| Ship | File explorer and version compare, Export center (ZIP, VS Code, Colab, HF Space bundle), API publishing pinned to a version, container workspace, Hugging Face wizard, watsonx section | UX-10, 15–18, 27 |
| Settings and Marketplace | Defaults, personal templates, data and privacy, audit log; marketplace tabs | UX-14, 19–23 |
| Matrix engine | Change sets verified by file content, never by file names | UX-29 |
| MCP gateway | Local-only gateway (M0/M1), reviewable drafts, single-use approvals, idempotency | AGF-001…020 |

## Release gates

| Gate (roadmap) | Status | Evidence / gap |
|---|---|---|
| UX-01…UX-30 complete; unsupported items have a maintainer decision and tracking issue | **Not met** | 14 rows DONE pending merge review, 15 PARTIAL, 1 NOT STARTED (UX-24 native shells). Decisions listed below are open. |
| Protocol conformance and a real Inspector connection | **Not met** | MCP SDK client tests and a loopback smoke (8/8) pass. The MCP Inspector was not run (needs Node.js 22; this machine has 20). |
| A real ChatGPT test connection; client-specific checks before claiming Claude/Codex | **Not met** | Needs remote MCP with OAuth (M2), which is not implemented. No client compatibility is claimed. |
| The same approved spec and hash is stored, run and exported; deterministic archive | **Met for the tested paths** | Backend tests; `mcp_smoke.py` shows draft = created version = MCP export = REST download header. Export formats are byte-identical across builds (tests). |
| Writes scoped, authenticated, replay-safe, attributable; cross-user access fails closed | **Met for REST and local MCP** | Ownership answers 404 (tests per endpoint, including test cases and drafts); idempotent replay and single-use approvals tested; audit log. Remote MCP stays closed. |
| Clean installation, migrations, durable run recovery, limits, restore and rollback | **Partial** | The HF image builds from a clean stage of `HEAD` and its smoke passes; migration chain checked (20 tables). PostgreSQL, Compose and Helm not run; restore and rollback not documented or tested. |
| No unresolved critical or high security findings for the intended threat model | **Not assessed** | No independent security review. Residual risks: [SECURITY.md](SECURITY.md), [THREAT_MODEL.md](../roadmap/v0.3.0/adr/THREAT_MODEL.md). |
| Test records separate test doubles from real inference and manual checks | **Met** | Browser tests use the scripted model test double and say so. No real-model run of the new screens was made in this work. |
| Goals: first agent within 5 minutes, ≥ 95 % success on a corpus, zero cross-user successes | **Not measured** | No corpus or timing study was run. |

## Verification performed (2026-12-18, this machine: Windows 11 + WSL)

| Check | Command | Result |
|---|---|---|
| Backend | `bash scripts/dev/test.sh backend` | 389 passed, 0 skipped (175 at baseline) |
| Backend types | `mypy` (strict) | No issues in 84 source files |
| Engine | `bash scripts/dev/test.sh engine` | 390 passed, 2 skipped — both need the separate matrix-builder checkout (379 + 2 skipped at baseline) |
| Lint | `bash scripts/dev/test.sh lint` | `ruff check` passes; `ruff format --check` fails on 5 backend files that already failed at baseline and were not touched |
| Frontend | `tsc -b`, `eslint --max-warnings 0`, `vitest`, `vite build` (WSL) | all pass; 16 files / 149 unit tests; entry bundle 259 kB (82.9 kB gzip) |
| Migrations | `scripts/dev/check_migrations.py` | 20 tables, models match |
| Browser | `e2e/web` on the real backend with the scripted model test double, Chromium 1440×900 and Pixel 5 | 15 passed, 1 skipped (the palette keyboard test is desktop-only); repeated runs on one server pass |
| MCP | `scripts/dev/mcp_smoke.py` (real uvicorn on loopback, MCP SDK client) | 8/8 checks |
| HF Space image | `bash scripts/dev/hf-smoke.sh` (the working tree staged as a commit would be, then `docker build` and `hf/smoke.sh` as in CI) | 10/10 steps pass: unconfigured Space not ready, owner is the only administrator and cannot be deleted, registration refused, limits, Hugging Face sign-in redirect and replay refusal, no guest builder, keys kept across restart |
| HF sign-in in a browser | `scripts/dev/hf_signin_check.py` with a test-double Hugging Face | 20/20 checks, including the framed Space page opening a signed-in tab |
| HF unit tests | `bash scripts/dev/test.sh hf` | 7 passed |
| Accessibility (basic) | Playwright pass over 29 routes × 2 sizes: one h1, one main landmark, named controls, labelled fields, alt text, unique ids | no findings after two fixes. Not a WCAG audit: no contrast or screen-reader testing |
| Screens | `scripts/dev/studio_screens.py`, desktop/laptop/tablet/phone, light and dark | reviewed; layout defects found this way were fixed |
| Real models | Local OllaBridge gateway (0.1.9) connected from Settings; agents planned, run and checked in Test Lab | 5 agents pass: documents with citations (`internal-qwen3-8-27b`), calculator (`internal-gpt-oss-120b`), CSV table queries (`internal-glm-5.3`), a webhook that paused for approval and sent nothing once declined (`internal-deepseek-v4-1-flash`), and a local model (`qwen2.5:3b`). Diagnostics pass 6/6 on reasoning models. Token counts through OllaBridge 0.1.9 are not measured (see below) |

## Found and fixed during this assessment

- **Run event stream could drop the result** (predates this branch). The stream read
  events before the run status; a run finishing between the two reads ended the stream
  without its last events. Seen as an intermittent backend test failure (1 in 6 runs). The
  status is now read first, and a regression test forces the interleaving (`1fc0870`).
- **Strict mypy** had nine errors from the track merges; fixed without changing behaviour
  (`a1dd5e2`).
- **Provider diagnostics failed on reasoning models.** A 16-token budget was spent on
  reasoning before any answer, so working models were reported as broken. The budget is
  now 512 (`c8f36f3`); checked against `internal-gpt-oss-120b` and
  `internal-deepseek-v4-1-flash`.
- **OllaBridge pairing used the cloud protocol only.** A gateway on this computer answers
  `POST /pair`, not `/device/pair-simple`; the platform now detects which one it talks to
  (`d057d15`).
- **`localhost` can stall on Windows.** With OllaBridge inside WSL, each request to
  `localhost` waited about 21 s for IPv6 before falling back to IPv4. The local gateway
  defaults to `127.0.0.1`, and Settings offers to switch when `localhost` is typed.

## Found outside this repository

- **OllaBridge 0.1.9 drops token usage.** The gateway records the model's usage in its own
  ledger but leaves it out of `/v1/chat/completions` (streaming and not), so runs through
  it show token counts as not measured, and Test Lab token budgets fail as not measured
  rather than passing. Measured end to end with a patched gateway: a run reported
  1,263 measured tokens. The patch sits on a local OllaBridge branch and is not submitted.

## Not verified

- Most new screens against a real model: only Settings → Models, model planning, runs and
  Test Lab were exercised with real models (through a local OllaBridge gateway).
- OllaBridge Cloud, MatrixHub, GitHub sign-in, Vault and hosted model providers.
- PostgreSQL, Docker Compose and the Helm chart.
- Native desktop and mobile shells (UX-24).
- A real Hugging Face sign-in (the exchange is tested against a test double), and the
  number of proxies in front of the live Space (`AG_TRUST_PROXY_HOPS=1`).
- MCP with real assistant clients, and the MCP Inspector.
- Screens without a browser test: export downloads, the API publishing wizard, Runtime,
  the Hugging Face wizard, version compare and the draft approval button.

## Decisions needed from the maintainers

1. **Merging is deploying.** `.github/workflows/hf-space.yml` rebuilds the public Hugging
   Face Space on every push to `master` that touches `hf/`, `frontend/` or `backend/`.
   Merging this branch publishes it. Decide whether to deploy or pause the workflow first.
2. **Public hosted runs on the Space.** Every Hugging Face account can now sign in and
   start runs, within per-person quotas (1 at a time, 20 a day; `hf/Dockerfile`) and
   process limits, but without a container sandbox. Accept this, lower the quotas, or set
   `AG_HF_OAUTH_ALLOW_SIGNUP=false` before merging. Attach persistent storage first, or
   users' work is erased on every restart.
3. **MCP on shared machines.** In local mode any local process can call the Studio approve
   endpoint; ADR-002 lists options. Pick one before `AG_MCP_ENABLED` is used on a shared
   machine. Remote MCP (OAuth, M2) needs maintainer decisions and outside registrations.
4. **Deprecated compatibility API.** `/api/v1/compatibility/*` now answers with
   `Deprecation` and `Link` headers pointing to `/api/v1/frameworks`. Removing it is a
   breaking change.
5. **Blocked by design or by missing services** — build, defer or drop, each with an issue:
   container builds and registry push (no isolated build service; the Docker socket is
   never exposed), Hugging Face publishing from the server (no connection or token
   storage), watsonx Orchestrate import (never verified against a tenant), HomePilot and
   Azure AI adapters, MatrixHub import and an MCP server catalogue (need a connected hub),
   a Matrix contract panel in Studio (needs a local-only surface), supervisor and
   group-chat patterns, AutoGen, Strands, LlamaIndex and Custom generators.
6. **Dependency drift.** The local venv runs FastAPI 0.116 with Starlette 0.48 (the MCP SDK
   was installed with those as constraints), while the HF image resolved FastAPI 0.168 and
   Starlette 1.10. Both pass their checks, but the backend's dependency ranges should be
   pinned to what is tested.
7. **Pre-existing lint failures.** Five backend files fail `ruff format --check`, so the
   lint target exits 1 on master and on this branch.

## Reproduce

```bash
bash scripts/dev/test.sh backend && bash scripts/dev/test.sh engine && bash scripts/dev/test.sh frontend
.venv/Scripts/python.exe scripts/dev/check_migrations.py
.venv/Scripts/python.exe e2e/web/serve.py          # then, in WSL:
bash scripts/dev/wsl.sh "cd e2e/web && E2E_NO_SERVER=1 npx playwright test"
.venv/Scripts/python.exe scripts/dev/mcp_smoke.py
bash hf/stage.sh /tmp/stage && docker build -t agent-generator-hf:smoke /tmp/stage && bash hf/smoke.sh agent-generator-hf:smoke
bash scripts/dev/hf-smoke.sh                                    # the same from the working tree
.venv/Scripts/python.exe scripts/dev/hf_signin_check.py out/hf  # Hugging Face sign-in in a browser
```
