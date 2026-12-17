---
title: Agent Generator
emoji: 🤖
colorFrom: blue
colorTo: indigo
sdk: docker
app_port: 7860
license: apache-2.0
pinned: false
short_description: Build AI agents. Own your code. Run anywhere.
---

# Agent Generator — hosted preview

This Space serves the real Agent Generator v0.2.1 frontend and platform API
from the same source commit. [Project repository](https://github.com/ruslanmv/agent-generator).

This is initially an **owner-only preview**, not an anonymous multi-user service.
Open the direct `*.hf.space` URL (the embedded app provides a link).
The authenticated application stays unframed for cookie and clickjacking protection.

## Required Space configuration

In Space Settings → Variables and secrets, add these **runtime secrets**:

- `AG_HF_ADMIN_EMAIL`: your owner email (max 64 characters).
- `AG_HF_ADMIN_PASSWORD`: a strong unique password (10–256 characters).
- `AG_JWT_SECRET`: generate with `python -c "import secrets; print(secrets.token_hex(32))"`.
- `AG_SECRETS_KEY`: generate with `python -c "import os,base64; print(base64.urlsafe_b64encode(os.urandom(32)).decode())"`.

The public HTTPS URL is discovered from Hugging Face's runtime `HF_SPACE_HOST`
(or `SPACE_HOST` on older deployments). An explicit **variable** `AG_PUBLIC_URL`
overrides discovery, for example `https://ruslanmv-agent-generator.hf.space`.
Do not set the Hugging Face reserved host variables yourself.

If required secrets are missing or invalid, the container serves a read-only
**Setup required** page. No platform API, database or execution worker starts.
`/livez` reports the setup process is alive; `/readyz`, `/healthz` and platform
API requests return HTTP 503. Add the secrets in Space Settings and restart to
activate the authenticated platform. Never submit credentials to the setup page.

Do not put secrets in Git or Docker build arguments. Keep the Space private while testing.
The bootstrap creates the owner before serving requests; signup and owner deletion are
disabled. Restart never resets an existing account's password. Configure an actual
model connection in Settings after signing in. The Space does not include free inference.

SQLite defaults to `/app/data` (ephemeral when the container is replaced). For durable
state, configure a supported persistent writable volume or external database, and keep
the encryption key stable. Do not upload sensitive data to an ephemeral preview.

## Local verification

From the repository root after committing the changes:

```bash
make hf-build
make hf-test
```

The smoke test checks the unconfigured setup page and blocked APIs, then the
configured container's readiness, auto-discovered URL, session, capabilities, SPA,
owner login, registration denial and access controls. It does not exercise live inference.
The deployment workflow stages committed source only, builds and tests the same Dockerfile,
then pushes to the Space. The old `hf/space_app` and `hf/requirements.txt` are legacy
and are not deployed by this workflow.

Public signup, full multi-tenant execution isolation and live-provider deployment
validation are outside this hotfix. Do not enable anonymous local mode on a hosted Space.
