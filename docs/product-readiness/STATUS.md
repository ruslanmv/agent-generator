# Status — platform with the v0.3.0 Studio

Last updated 2026-12-18 on branch `feat/v0.3.0-studio`. What works, how it was checked, and
what is not done. "Verified" means a check below ran and passed in this repository on that
date. Nothing on this branch has been pushed, merged, deployed, published or tagged.

| Document | For |
|---|---|
| [RELEASE_READINESS.md](RELEASE_READINESS.md) | Verdict, release gates, decisions the maintainers need to take |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Components, shared services, main flows, data |
| [SECURITY.md](SECURITY.md) | Controls with their evidence, residual risks |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Targets, settings, what is and is not verified |
| [PARITY_TRACKER.md](../roadmap/v0.3.0/PARITY_TRACKER.md) | Feature-by-feature status of the Studio (UX-01…30) and the MCP gateway |

## Summary

| Area | State | How it was checked |
|---|---|---|
| Agent runtime (LangGraph, tools, documents, approvals, dry run) | Works | Engine tests; real model runs (Ollama `qwen2.5:3b`, 2026-12-17) |
| Platform API `/api/v1` | Works | Backend tests; browser tests |
| Run execution (worker processes, queue, stream, cancel, limits) | Works on this machine (Windows) | Backend tests; browser tests |
| Studio web app (ten destinations, wizard, pipeline editor, Run console, Test Lab, History, Export, Runtime, Settings, Marketplace) | Works on desktop and phone sizes | Type-check, lint, unit tests, build; browser tests at 1440×900 and Pixel 5; screenshots at four sizes in both themes; basic accessibility pass; mobile audit (2026-12-18): 33 screens at 320, 375, 390 and 412 px, a phone held sideways and a tablet, with touch emulation in Chromium: no sideways scrolling, form fields 16 px, touch controls 40–44 px; canvas pans and pinch-zooms by touch; on a throttled phone profile (Lighthouse's mobile settings) the main content appears in 1.6–2.2 s |
| Model connections and diagnostics | Works with Ollama; test double in CI | Screenshot run (2026-12-17); backend tests |
| OllaBridge on this computer | Works with a real gateway (OllaBridge 0.1.9, local trust) | Connected from Settings in a browser (2026-12-18). Agents planned by the model, run and checked in Test Lab on `internal-qwen3-8-27b` (documents, citations), `internal-gpt-oss-120b` (calculator), `internal-glm-5.3` (CSV table queries), `internal-deepseek-v4-1-flash` (webhook paused for approval, declined, nothing sent) and `qwen2.5:3b` (local Ollama). Token counts are not measured through OllaBridge 0.1.9, which drops the model's usage. Pairing and API-key modes are covered by a test double only |
| OllaBridge Cloud pairing | Works against a test double | Backend tests; **real OllaBridge Cloud not verified** |
| Export (ZIP, VS Code, Colab, HF Space bundle, container workspace) | Works | Backend tests; byte-identical builds; exported project's own tests pass in a clean interpreter |
| Publish as an API | Works locally | Backend tests (key shown once, version pinned, revoke) |
| MCP gateway (local, off by default) | Works on loopback | Backend tests; `mcp_smoke.py` 8/8 with the MCP SDK client; **no real assistant client or Inspector** |
| Hugging Face Space image | Works | Image built from this branch; `hf/smoke.sh` passes (owner sign-in, guest builder, restart) |
| Docker Compose / PostgreSQL / Helm | Not verified | — |
| GitHub sign-in, Vault secrets, MatrixHub | Not verified against real services | Covered only by unit tests or not at all |
| Desktop (Tauri) and mobile (Capacitor) shells | Not verified | The web build they wrap passes |

## Test results (2026-12-18)

| Suite | Command | Result |
|---|---|---|
| Engine | `bash scripts/dev/test.sh engine` | 390 passed, 2 skipped (both need the separate matrix-builder source checkout) |
| Backend | `bash scripts/dev/test.sh backend` | 354 passed, 0 skipped |
| Backend lint | `bash scripts/dev/test.sh lint` | `ruff check` passes; `ruff format --check` fails on 5 files that already failed before this work |
| Backend types | `mypy` (strict; Linux and Windows platform) | No issues in 83 source files |
| Web app | `bash scripts/dev/test.sh frontend`, `npm run lint` | Type-check, 149 unit tests, lint (zero warnings) and build pass; entry bundle 259 kB, served gzip-compressed (83 kB); pages load on demand |
| Browser tests | `e2e/web`, 8 flows × desktop + phone | 15 passed, 1 skipped (the keyboard palette test is desktop-only) |
| Migrations | `scripts/dev/check_migrations.py` | Migrations match the models (20 tables) |
| MCP | `scripts/dev/mcp_smoke.py` | 8/8 checks |
| HF Space | `hf/stage.sh`, `docker build`, `hf/smoke.sh`; `bash scripts/dev/test.sh hf` | All smoke checks pass; 7 unit tests pass |
| Real model | `scripts/dev/screenshots.py` with Ollama `qwen2.5:3b` (2026-12-17, before the Studio work) | Diagnostics 6/6; model-planned agent created; chat runs with citations |

The browser tests use a scripted **test double** for the model; they prove the product's
plumbing, not answer quality. The new Studio screens have not been checked against a real
model.

## Known gaps

1. **Merging deploys.** `.github/workflows/hf-space.yml` rebuilds the public Space on every
   push to `master` that touches `hf/`, `frontend/` or `backend/`. The image now runs the
   real platform and passes its smoke test, but merging is a public deployment and needs
   the maintainers' approval.
2. **Containers and Kubernetes.** The backend image and Compose/Helm files have not been
   rebuilt or run against this version.
3. **External services** not exercised: OllaBridge Cloud, MatrixHub, GitHub OAuth, Vault,
   any hosted model provider, real MCP clients.
4. **Process isolation** is a separate interpreter with resource limits on POSIX; it is not
   a container or VM sandbox. Agents run only the reviewed runtime from a declarative
   specification — no user-written code.
5. **Studio parity is partial.** 14 of 30 tracker rows are done, 15 partial and 1 not
   started; the blocked parts are named in the tracker and in RELEASE_READINESS.md.
6. **Backup, restore and rollback** are not documented or tested.
7. **Token counts through OllaBridge 0.1.9** are not measured: the gateway leaves the
   model's usage out of its replies. Runs say so, and Test Lab token budgets fail as not
   measured.
8. **Phones were checked in Chromium with touch emulation only.** iOS Safari and real
   Android or iOS devices have not been tested. The web fonts load from Google Fonts: a
   third-party request that blocks the first paint until it answers (about 60 kB).

## Changes to this machine during the work

- Ollama model `qwen2.5:3b` was pulled (remove with `ollama rm qwen2.5:3b`).
- Ollama model `qwen2.5:7b` was pulled for the README screenshots (remove with
  `ollama rm qwen2.5:7b`).
- Playwright and Chromium were installed in the project venv (Windows) and Chromium for
  `e2e/web` in WSL (`~/.cache/ms-playwright`).
- The MCP SDK (`mcp`) was installed in the project venv for the gateway's tests.
- Docker image `agent-generator-hf:smoke` was built in WSL (remove with
  `docker image rm agent-generator-hf:smoke`).
