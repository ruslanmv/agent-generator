# Status — platform 1.0

Last updated 2026-12-17. What works today, how it was checked, and what is not done.
"Verified" means a check below ran and passed in this repository on that date. Nothing
here has been deployed or released; no change has been committed or pushed.

## Summary

| Area | State | How it was checked |
|---|---|---|
| Agent runtime (LangGraph, tools, documents, approvals) | Works | Engine tests; real model runs (Ollama `qwen2.5:3b`) |
| Platform API `/api/v1` | Works | Backend tests; browser tests; screenshot run against a real model |
| Run execution (worker processes, queue, stream, cancel, limits) | Works on this machine (Windows) | Backend tests; browser tests |
| Web app | Works on desktop and phone sizes | Type-check, build, lint; browser tests at 1440×900 and Pixel 5 |
| Model connections and diagnostics | Works with Ollama; test double in CI | Screenshot run (all six checks pass on `qwen2.5:3b`); backend tests |
| OllaBridge pairing | Works against a test double | Backend tests; **real OllaBridge Cloud not verified** |
| Export | Works | Backend tests; exported project's own tests pass in a clean interpreter |
| Publish as an API | Works locally | Backend tests (key shown once, least privilege, revoke) |
| Hugging Face Space | **Broken by this change if deployed** | The Space still serves the old demo API; see below |
| Docker Compose / PostgreSQL / Helm | Not verified | — |
| GitHub sign-in, Vault secrets, MatrixHub | Not verified against real services | Covered only by unit tests or not at all |
| Desktop (Tauri) and mobile (Capacitor) shells | Not verified | The web build they wrap passes |

## Test results (2026-12-17)

| Suite | Command | Result |
|---|---|---|
| Engine | `bash scripts/dev/test.sh engine` | 379 passed, 2 skipped (both need the separate matrix-builder source checkout) |
| Backend | `bash scripts/dev/test.sh backend` | 175 passed, 0 skipped |
| Backend lint | `ruff check app tests` | All checks passed |
| Backend types | `mypy` (Linux and Windows platform) | No issues in 55 source files |
| Web app types | `npm run typecheck` | Passed |
| Web app build | `npm run build` | Passed (299 kB JS, 91 kB gzipped) |
| Web app lint | `npm run lint` (zero warnings allowed) | Passed |
| Browser tests | `e2e/web`, 3 flows × desktop + phone, repeated 3 times | 18 of 18 passed |
| Migrations | `scripts/dev/check_migrations.py` | Migrations match the models |
| Real model | `scripts/dev/screenshots.py` with Ollama `qwen2.5:3b` | Diagnostics 6/6 pass; model-planned agent created; 2 chat runs succeeded with citations |

The browser tests use a scripted **test double** for the model; they prove the product's
plumbing, not answer quality. Real-model behaviour was checked with a 3B local model only:
it sometimes answers without searching the documents unless the question mentions them.

## Known gaps

1. **Hugging Face Space.** `.github/workflows/hf-space.yml` rebuilds the Space on every push
   to `master` that touches `frontend/`. The Space image serves the old demo API
   (`hf/space_app`), which the new web app does not call, so the Space would show
   "Can't reach the Agent Generator server". Before merging: either run the real backend in
   the Space image (and decide how a public demo signs users in and which model it uses), or
   pause that workflow.
2. **Containers and Kubernetes.** The backend image and Compose/Helm files have not been
   rebuilt or run against this version; the backend image must also include the engine
   package and the built web app.
3. **External services** not exercised: OllaBridge Cloud, MatrixHub, GitHub OAuth, Vault,
   any hosted model provider.
4. **Process isolation** is a separate interpreter with resource limits on POSIX; it is not
   a container or VM sandbox. Agents run only the reviewed runtime from a declarative
   specification — no user-written code.
5. **Remaining readiness documents** (ARCHITECTURE, SECURITY, DEPLOYMENT, RELEASE_READINESS)
   are not written yet.

## Changes to this machine during the work

- Ollama model `qwen2.5:3b` was pulled (remove with `ollama rm qwen2.5:3b`).
- Playwright and Chromium were installed in the project venv (Windows) and Chromium for
  `e2e/web` in WSL (`~/.cache/ms-playwright`).
