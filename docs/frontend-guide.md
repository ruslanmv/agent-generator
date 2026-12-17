# Web app guide

The web app is how most people use Agent Generator: describe a job, review the agent it
drafts, then chat with it, give it documents, and publish or export it. It is a React +
TypeScript single-page app (`frontend/`) that talks only to the platform API (`/api/v1`).
Every screen shows real data from your server — there are no sample agents or fake runs.
When something is loading, empty or failing, the screen says so.

## Run it

```bash
make install     # once: engine, backend and web app
make start       # backend on :8000, web app on http://localhost:5173
```

`make start` binds both servers to `127.0.0.1`. The web app's dev server forwards `/api` to
the backend, so the browser sees one origin. To serve the built app from the backend
instead (one process, as in Docker):

```bash
npm --prefix frontend run build
cd backend && AG_SPA_DIR=../frontend/dist python -m uvicorn app.main:app   # → http://localhost:8000
```

## A tour

The screenshots below come from a real server, with a local model (Ollama, `qwen2.5:3b`)
answering. To retake them, see [Regenerating the screenshots](#regenerating-the-screenshots).

### Create — describe the job

One or two sentences are enough. Pick the model that should design the agent, or skip
it to get a simple draft from keyword rules (the review screen says which one you got).

![Create](assets/screenshots/create.png)

### Review — check before anything is saved

The draft shows the agent's name, model, instructions, steps, tools and what it is allowed
to do. Edit anything; nothing is stored until **Create agent**. The stored version is
exactly what you reviewed.

![Review](assets/screenshots/review.png)

### My Agents

Every agent you own, with its state: ready, needs a model, export only (frameworks that
do not run in the app), published.

![My Agents](assets/screenshots/agents.png)

### Chat — the real agent

Each message is a run on the server: the agent's model, tools and documents. Replies
stream in; tool use and approval requests appear as they happen; answers from documents
cite their sources. **Details** opens the full run.

![Chat](assets/screenshots/chat.png)

### Knowledge — the agent's documents

Upload PDF, Markdown, text or CSV files. Each file shows whether it was indexed
and how many passages it has; failed files say why. **Test what the agent finds** runs the
same search the agent uses.

![Knowledge](assets/screenshots/knowledge.png)

### Tools — what the agent may do

Tools come from a reviewed catalogue. Turning one on shows exactly what the agent may then
do (reach the internet, act on outside systems, read documents). Tools that act on outside
systems always ask for approval. Changing tools saves a new version; earlier versions stay.

![Tools](assets/screenshots/tools.png)

### Workflow — how it works and its versions

The agent's steps in order, with the worker and tools of each. Versions are immutable:
restoring an old one creates a new version with the same specification. In Developer mode
this tab also shows the full specification (editable as JSON) and the generated project
files.

![Workflow](assets/screenshots/workflow.png)

### Activity — every run

All runs of all your agents — chats, API calls — with status, duration and, in Developer
mode, token counts. A run's page shows each step, approvals, the answer, usage and errors,
live while it runs.

![Activity](assets/screenshots/activity.png)
![Run details](assets/screenshots/run.png)

### Templates

Four tested starting points: Document Assistant, Research Assistant, Customer Support
(asks before sending anything outside) and Data Analyst. Each card says what it needs.
When the server is connected to MatrixHub, its catalogue appears as a second tab.

![Templates](assets/screenshots/templates.png)

### Settings — models and account

Add any OpenAI-compatible endpoint (a provider key, or a local server such as Ollama), test
it, and see which checks pass: connection, key, model list, compatibility, streaming, tool
calling. Keys are encrypted and never shown again. OllaBridge pairing lives here too.

![Model settings](assets/screenshots/settings-models.png)

### On a phone

The same app on a small screen: the side bar becomes a bottom navigation bar.

<img src="assets/screenshots/mobile-chat.png" alt="Chat on a phone" width="300">

## Simple and Developer mode

Simple mode (the default) shows plain language: steps, documents, what the agent may do.
**Developer mode** (switch at the bottom of the side bar) adds the specification as JSON,
generated files, run ids, model calls, raw tool arguments and output, and token counts.

## For developers

- API types are generated from the backend's OpenAPI document — never edit
  `src/api/schema.ts` by hand: `bash scripts/dev/gen-api-types.sh`.
- `src/api/` — client (cookies, refresh, errors), endpoints, type names.
- `src/lib/` — session, preferences, data hooks (`useAsync`, `useAction`), the run stream
  (`useRunStream`, server-sent events with resume), formatting, specification editing.
- `src/components/ui/` — loading, empty, error and notice states, dialogs, forms, layout.
- `src/pages/` — one folder per area: `create`, `agents`, `agent` (the tabs), `templates`,
  `activity`, `settings`.
- Checks: `bash scripts/dev/test.sh frontend` (type-check + build) and `npm run lint`.
- Browser tests: `e2e/web` (Playwright) drive the real backend with a scripted test-double
  model — see `e2e/web/serve.py`.

## Regenerating the screenshots

```bash
bash scripts/dev/test.sh frontend                      # build frontend/dist
uv pip install --python .venv/Scripts/python.exe playwright
.venv/Scripts/python.exe -m playwright install chromium
.venv/Scripts/python.exe scripts/dev/screenshots.py    # needs a model; default: local Ollama qwen2.5:3b
```

The script starts a temporary server, creates real content through the API (a tested
model connection, a Document Assistant with this repository's README, a chat), walks
through the screens and saves the PNGs here. Answers come from the model, so each run
produces different text. Small local models sometimes answer without searching the
documents unless the question mentions them, so the script's questions name the README.
