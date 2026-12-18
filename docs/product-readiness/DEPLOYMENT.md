# Deployment

How the platform is run, what has been verified for the v0.3.0 Studio branch
(2026-12-18), and what has not. Settings are environment variables with the `AG_` prefix,
defined in `backend/app/settings.py`.

## Targets

| Target | How | Verified on this branch |
|---|---|---|
| Local development | Backend with uvicorn, web app with Vite; helpers in [scripts/dev/](../../scripts/dev/README.md) | Yes: backend, engine and frontend suites |
| Local end-to-end server | `.venv/Scripts/python.exe e2e/web/serve.py`: the real backend in local auth mode, the built web app and a scripted model **test double** on port 9911; a fresh temporary database per start | Yes: browser suite on Chromium and Pixel 5 |
| Hugging Face Space | `hf/Dockerfile`, staged by `hf/stage.sh` from committed files | Yes: image built from `HEAD` and `hf/smoke.sh` passed |
| Backend container | `backend/Dockerfile` (multi-stage, distroless runtime, non-root) | **No** |
| Docker Compose, PostgreSQL | — | **No** |
| Kubernetes | Helm chart in `deploy/helm/` | **No** |
| Desktop and mobile shells | Tauri and Capacitor in `shells/` | **No** |

The root `Dockerfile` is the older engine/CLI image; it does not serve the platform.

## Settings that matter for a deployment

| Variable | Default | Notes |
|---|---|---|
| `AG_ENV` | `dev` | `prod` switches to JSON logs, refuses to start with unsafe settings and hides the API docs page |
| `AG_AUTH_MODE` | `local` | `local` is a single user on this computer; use `password` or `github` for anything shared |
| `AG_DATABASE_URL` | SQLite file | SQLite has one writer; PostgreSQL is supported by the code but was not run here |
| `AG_AUTO_MIGRATE` | `true` | Alembic migrations run at startup (chain `0001` → `0002` → `0003_account_data` → `0003_publish_pin` → `0003_test_lab` → `0003_mcp_drafts`) |
| `AG_SECRETS_BACKEND`, `AG_SECRETS_KEY` | `db`, none | The `db` backend needs a key; keep it outside the image and back it up with the database |
| `AG_PUBLIC_URL`, `AG_TRUST_PROXY`, `AG_TRUST_PROXY_HOPS` | —, `false`, `1` | Set the proxy flag only behind a trusted reverse proxy; hops = how many proxies append to `X-Forwarded-For` |
| `AG_HF_OAUTH_CLIENT_ID`, `AG_HF_OAUTH_CLIENT_SECRET`, `AG_HF_OAUTH_PROVIDER_URL`, `AG_HF_OAUTH_ALLOW_SIGNUP` | —, —, `https://huggingface.co`, `true` | "Continue with Hugging Face" beside `password` or `github` sign-in (OpenID Connect + PKCE; the secret is optional). Redirect URI: `<AG_PUBLIC_URL>/api/v1/auth/huggingface/callback` |
| `AG_WORKER_MODE` | `embedded` | `off` disables running agents (the API endpoint target becomes unavailable) |
| `AG_SPA_DIR`, `AG_DATA_DIR` | — | Built web app and data directory |
| `AG_OLLABRIDGE_URL` | — | OllaBridge server for device pairing (the HF image uses `https://app.ollabridge.com`). A gateway on the same computer (`ollabridge start`, default `http://127.0.0.1:11435`) is connected from Settings → Models without this setting, where private model addresses are allowed |
| `AG_ALLOW_PRIVATE_MODEL_URLS`, `AG_ALLOW_PRIVATE_TOOL_URLS` | models: allowed only in `local` auth mode; tools: off | Keep both off on shared servers |
| `AG_MATRIX_HUB_URL` | — | Enables the MatrixHub tab; not verified against a real hub |
| `AG_RETENTION_DAYS` | `90` | Old runs are removed by the hourly sweep (`0` keeps them) |
| `AG_MCP_ENABLED` | `false` | Local MCP gateway; served only in `local` auth mode to loopback clients. Needs the backend's `mcp` extra |

## Hugging Face Space

- Space secrets: `AG_HF_ADMIN_EMAIL` and `AG_HF_ADMIN_PASSWORD`. Nothing else is required on a
  fresh install; the image generates and keeps its own keys in its data directory.
- `hf_oauth: true` in `hf/README.md` makes Hugging Face pass the Space's OAuth client to
  the container; `serve.py` maps `OAUTH_CLIENT_ID` and `OPENID_PROVIDER_URL` to
  `AG_HF_OAUTH_CLIENT_ID` and `AG_HF_OAUTH_PROVIDER_URL`. Everyone signs in with Hugging
  Face; the owner signs in with email.
- Until the secrets are set the Space is live but platform routes answer 503 ("Setup
  required").
- **Data is lost on restart unless persistent storage is enabled**: set
  `AG_DATA_DIR=/data` and `AG_DATABASE_URL=sqlite+aiosqlite:////data/agent_generator.db`
  as Space variables once Hugging Face persistent storage is attached.
- Per-person limits live in `hf/Dockerfile`; a Space variable with the same name replaces
  any of them (table in `hf/README.md`).
- `.github/workflows/hf-space-pr.yml` builds the image and runs `hf/smoke.sh` on pull
  requests.
- **`.github/workflows/hf-space.yml` deploys the public Space on every push to `master`
  that touches `hf/`, `frontend/` or `backend/`.** Merging this branch is a public
  deployment; it needs the maintainers' approval.

## Not covered yet

- Backup, restore and rollback procedures (database, data directory and secrets key
  together) are not written or tested.
- Dependency versions differ between the local venv (FastAPI 0.116, Starlette 0.48) and
  the HF image (FastAPI 0.168, Starlette 1.10); both pass their checks. Pin the backend's
  ranges to what is tested before a release.
- Remote MCP (OAuth) and any MCP ingress are not implemented.
