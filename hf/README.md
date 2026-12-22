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
hf_oauth: true
hf_oauth_scopes:
  - inference-api
---

# Agent Generator on Hugging Face

This Space runs the real Agent Generator Studio and platform API, built from one source
commit. [Project repository](https://github.com/ruslanmv/agent-generator).

**Anyone with a Hugging Face account can use it.** Select **Continue with Hugging Face**
to get the full Studio in a private workspace of your own: create agents, add documents,
connect a model, run, test, export and publish. Other users cannot see your agents,
documents, runs or keys. The Space owner is the only administrator; administrator pages
(such as the audit log) are the only part an ordinary account does not have.

## How sign-in works

- **Hugging Face sign-in** uses OpenID Connect with PKCE (`hf_oauth: true` above). Signing
  in requests only the `openid` and `profile` scopes: no email, repositories or inference
  access. The app keeps your Hugging Face account ID, username and avatar address and
  discards the sign-in token.
- **Hugging Face models are a separate, optional consent** (see Models below). Only if you
  select **Connect Hugging Face models** does Hugging Face ask you to allow inference
  calls (`inference-api`, declared in `hf_oauth_scopes` above).
- A signed, HttpOnly, ten-minute cookie ties each sign-in to the browser that started it,
  so a sign-in link replayed in another browser signs nobody in. After sign-in the
  session uses the platform's usual HttpOnly cookies.
- **Inside the Space page** the app is embedded in a frame, and browsers do not keep the
  session cookies of embedded pages. The framed page therefore only shows links that
  open the Studio in its own tab, as Hugging Face recommends. Every other page refuses
  to be framed (clickjacking protection).
- **The owner** signs in with the email and password from the Space secrets (**Sign in
  with email**). Email registration is off: new accounts come only from Hugging Face.
- **Deleting an account:** Settings → Account → Delete account removes the account and
  everything it owns. The owner's account cannot be deleted, because the Space would be
  left without an administrator.

## Required Space configuration

In Space Settings → Variables and secrets, add these **runtime secrets**:

- `AG_HF_ADMIN_EMAIL`: your owner email (max 64 characters).
- `AG_HF_ADMIN_PASSWORD`: a strong unique password (10–256 characters).

Keep `hf_oauth: true` in this README's metadata. It makes Hugging Face create the Space's
sign-in app and pass its client ID to the container. Without it the Space starts, but
only the owner can sign in, and the logs say so.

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
activate the platform. Never submit credentials to the setup page.

Do not put secrets in Git or Docker build arguments. The bootstrap creates the owner
before serving requests. Restart never resets an existing account's password.

## Keep people's work: persistent storage

SQLite and the generated keys default to `/app/data`, **which is erased whenever the
Space restarts or is rebuilt**: every account, agent, document and saved key would be
lost. For real users, enable persistent storage in Space Settings (Hugging Face mounts it
at `/data`) and add these **variables**:

- `AG_DATA_DIR=/data`
- `AG_DATABASE_URL=sqlite+aiosqlite:////data/agent_generator.db`

Back up the **entire** data directory together (database and key file), with private
access. Until persistent storage is on, tell users their work is temporary.

## Models

The Space includes no free inference. Each person connects a model in Settings → Models
(their own key, stored encrypted for their account only), or pairs OllaBridge Cloud
(`https://app.ollabridge.com`, the default server). No pairing code or token is bundled.
Without a model, agents can still be drafted from keywords, edited and exported.

**Hugging Face models (Inference Providers).** In Settings → Models, **Connect Hugging
Face models** asks Hugging Face for permission to make inference calls on your behalf.
The token it returns becomes your own model connection to
`https://router.huggingface.co/v1`: stored encrypted for your account only, never shown
again, and deleted when you select **Disconnect**. Requests are billed to the Hugging
Face account you connect, using any credits its plan includes; they are not free (see
[Inference Providers pricing](https://huggingface.co/docs/inference-providers/pricing)).
The token expires (8 hours by default on Spaces); select **Reconnect** to renew it.
Recommended models are listed first when the router offers them: `openai/gpt-oss-120b`,
`deepseek-ai/DeepSeek-V4.1-Flash-1214`, `zai-org/GLM-5.3-Flash`, `Qwen/Qwen4-35B-A3B`
and `openai/gpt-oss-20b` (change the list with `AG_HF_INFERENCE_MODELS`). Removing
`hf_oauth_scopes` from the metadata turns the option off. Anywhere else, the
**Hugging Face** preset in Add connection takes a token you create yourself.

As owner you can offer one shared model to every signed-in user with the variables
`AG_MANAGED_LLM_BASE_URL`, `AG_MANAGED_LLM_MODELS` and the secret
`AG_MANAGED_LLM_API_KEY`. Everyone's runs then use your account at that provider,
within the limits below.

## Limits and isolation

Limits are set in `hf/Dockerfile`, and a Space variable with the same name replaces
any of them:

| Variable | Value | Meaning |
|---|---|---|
| `AG_MAX_CONCURRENT_RUNS` | 3 | Runs at the same time on the whole Space |
| `AG_MAX_CONCURRENT_RUNS_PER_USER` | 1 | Runs at the same time per person |
| `AG_MAX_QUEUED_RUNS_PER_USER` | 2 | Waiting runs per person |
| `AG_MAX_RUNS_PER_DAY` | 20 | Runs per person per day |
| `AG_MAX_AGENTS_PER_USER` | 20 | Agents per person |
| `AG_MAX_KNOWLEDGE_FILES_PER_AGENT` | 20 | Documents per agent |
| `AG_MAX_KNOWLEDGE_BYTES_PER_AGENT` | 20 MiB | Document storage per agent (uploads are at most 10 MiB each) |
| `AG_HF_OAUTH_ALLOW_SIGNUP` | true | `false`: only people who already have an account can sign in |

- Every agent, document, run, model connection and key belongs to one account; another
  account's resource answers 404.
- No user code runs. Agents run the reviewed runtime from a declarative specification,
  with tools only from the fixed catalogue (documents, tables, calculator, web search and
  fetch, webhooks that pause for approval).
- Model and tool requests to private or internal addresses are refused.
- Each run is a separate worker process with CPU, memory, file-size and time limits. It
  is **not a container sandbox**. Read the residual risks in
  [SECURITY.md](https://github.com/ruslanmv/agent-generator/blob/master/docs/product-readiness/SECURITY.md)
  before raising the limits.
- Sign-in and request rate limits key on the visitor address appended by Hugging
  Face's proxy (`AG_TRUST_PROXY=true`). Addresses a client writes into
  `X-Forwarded-For` itself are ignored.

## Existing installations

Leave any previously configured `AG_JWT_SECRET` and `AG_SECRETS_KEY` in place for the
first successful startup so they are adopted into the private key file. Do not remove
them unless the file is durably stored and backed up. Explicit keys remain supported and
must match saved keys. A missing key file for an existing or external database requires
the original encryption key; the app will not silently create an incompatible
replacement. An explicit public URL remains supported for non-Space hosting.

## Local verification

```bash
make hf-test                     # the committed HEAD, exactly as CI stages it
bash scripts/dev/hf-smoke.sh     # the working tree, before committing
```

The smoke test checks the unconfigured setup page and blocked APIs. On the configured
container it checks readiness, the discovered URL, key generation and restart
persistence, owner login and administrator rights, refused registration, the
last-administrator rule, the limits, and the Hugging Face sign-in redirect (PKCE,
scopes, callback, flow cookie, replay refusal). It also checks that the old guest
address leads to sign-in. It does not complete a real Hugging Face sign-in or call a
live model. The deployment workflow stages committed source only, builds and tests the
same Dockerfile, then pushes to the Space. The old `hf/space_app` and
`hf/requirements.txt` are legacy and are not deployed by this workflow.
