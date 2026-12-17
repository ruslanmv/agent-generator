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

The same React application serves the administrator sign-in and public guest
builder, both inside the Hugging Face Space and at its direct URL. Select
**Continue as guest** on the welcome screen (or visit `/guest`). Visitors can describe an agent or
select a starter template and download a real validated LangGraph Python
project. No account or model key is needed for generation. The guest builder
is stateless, uses the deterministic rules planner (not live inference),
and cannot access accounts, stored projects, credentials, uploads, publishing,
or hosted execution. It uses bounded inputs and a process-wide generation limit.

The full Studio remains an owner-only private workspace; sign-in opens
outside the Hugging Face frame to retain cookie and clickjacking protection.
This is not a public multi-tenant execution service.

## Required Space configuration

In Space Settings → Variables and secrets, add these **runtime secrets**:

- `AG_HF_ADMIN_EMAIL`: your owner email (max 64 characters).
- `AG_HF_ADMIN_PASSWORD`: a strong unique password (10–256 characters).

For a new Space, these are the only two required secrets. On the first configured
startup, Agent Generator generates independent cryptographically random signing
and Fernet encryption keys and saves them in `AG_DATA_DIR/hf-security.json` (0600).
They are reused on restart; neither key is derived from the owner password.

The public HTTPS URL is discovered from Hugging Face's runtime `HF_SPACE_HOST`
(or `SPACE_HOST` on older deployments). An explicit **variable** `AG_PUBLIC_URL`
overrides discovery, for example `https://ruslanmv-agent-generator.hf.space`.
Do not set the Hugging Face reserved host variables yourself.

If required secrets are missing or invalid, the container serves a read-only
**Setup required** page. No platform API, database or execution worker starts.
`/livez` reports the setup process is alive; `/readyz`, `/healthz` and platform
API requests return HTTP 503. Add the secrets in Space Settings and restart to
activate the authenticated platform. Never submit credentials to the setup page.

Do not put secrets in Git or Docker build arguments. Keep the Space private during validation; make it public only when the guest smoke checks pass.
The bootstrap creates the owner before serving requests; signup and owner deletion are
disabled. Restart never resets an existing account's password. Configure an actual
model connection in Settings → Models after signing in. OllaBridge Cloud
(`https://app.ollabridge.com`) is the default configured server and preferred
paired connection; paste a fresh device pairing code, select a real model and
test it. Other compatible providers remain available. No pairing code or token
is bundled and the Space does not include free inference.

SQLite and generated keys default to `/app/data`, which is ephemeral when the
Space container is replaced. Persist and back up the **entire** data directory
together (database and key file), with private access. On an ephemeral rebuild,
agents, saved credentials and sessions can be lost. Do not upload sensitive
data to an ephemeral preview.

Existing installations: leave any previously configured `AG_JWT_SECRET` and
`AG_SECRETS_KEY` in place for the first successful startup so they are adopted
into the private key file. Do not remove them unless the file is durably stored
and backed up. Explicit keys remain supported and must match saved keys.
A missing key file for an existing or external database requires the original
encryption key; the app will not silently create an incompatible replacement.
An explicit public URL remains supported for non-Space hosting.

## Local verification

From the repository root after committing the changes:

```bash
make hf-build
make hf-test
```

The smoke test checks the unconfigured setup page and blocked APIs, then the
configured container using only two owner secrets: readiness, auto-discovered URL,
private key generation and restart persistence, session, capabilities, SPA,
owner login, registration denial and access controls. It does not exercise live inference.
The deployment workflow stages committed source only, builds and tests the same Dockerfile,
then pushes to the Space. The old `hf/space_app` and `hf/requirements.txt` are legacy
and are not deployed by this workflow.

Public account signup, full multi-tenant execution isolation and live-provider deployment
validation are outside this hotfix. Do not enable anonymous local mode on a hosted Space.
