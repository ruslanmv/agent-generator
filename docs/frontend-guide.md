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

The screenshots below come from a real server, with a local model (Ollama, `qwen2.5:7b`)
answering. To retake them, see [Regenerating the screenshots](#regenerating-the-screenshots).

The side bar groups the screens by what you are doing: **Build** (Create, Projects,
Pipeline), **Operate** (Run, Test Lab, History) and **Ship** (Marketplace, Export, Runtime).
The project picker at the top keeps the selected agent as you move between them, and
<kbd>Ctrl</kbd> <kbd>K</kbd> opens a command palette to jump anywhere.

### Create — describe the job

One or two sentences are enough. Pick the model that should design the agent, or skip
it to get a simple draft from keyword rules (the review screen says which one you got).

![Create](assets/screenshots/create.png)

### Review — check before anything is saved

The draft shows the agent's name, model, framework, structure, agents, steps, tools and what
it is allowed to do, with the generated files and the checks. **Customize step by step**
walks through framework, agents and tasks, tools and memory, and safety and limits. Nothing
is stored until **Create agent**; the stored version is exactly what you reviewed.

![Review](assets/screenshots/review.png)

### Projects

Every agent you own, with its state: ready, needs a model, export only (frameworks that do
not run in the app) or published. Search, filter and sort, as cards or a list.

![Projects](assets/screenshots/projects.png)

### An agent

An agent's page says whether it is ready to run, what it does, its recent runs, its
permissions and limits, and where to go next. The tabs hold its chat, documents, tools,
workflow, files, versions, activity and settings.

![Agent overview](assets/screenshots/overview.png)

### Pipeline — shape the agent

The agent as a graph on a canvas, or as a list: model, input, steps, agents and their tools.
Add steps, agents and tools from the library, and edit any of them in the inspector.
Problems show in the validation bar as you edit, and the server checks again on save.
**Review & save** stores a new immutable version; earlier versions stay.

![Pipeline](assets/screenshots/pipeline.png)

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

### Run — live console and trace

Start a single run or a conversation with the current version. The console streams the
run's events; the summary shows its status, model, duration, measured tokens, tool calls
and sources; the trace shows each step. A run waiting for approval says so, and the trace
can be downloaded.

![Run](assets/screenshots/run.png)

### Test Lab — keep the behaviour in place

Save cases with assertions: text or a pattern in the output, the run's status, citations,
tools used or not, no approval requested, and time and token budgets. Every run is a fresh,
real run of the agent, evaluated on the server. A token budget the provider did not measure
fails as "not measured" instead of passing on a guess. **Suggestions** proposes cases from
the specification by rules, and **Compare** puts two runs side by side.

![Test Lab](assets/screenshots/test-lab.png)

### History — every run

All runs of all your agents (runs, chats, tests and API calls) with status, version,
duration, tokens and tool calls, filtered by agent, status, type and date. A run's page
shows each step, approvals, the answer, usage and errors, live while it runs.

![History](assets/screenshots/history.png)

### Export — from one immutable version

Choose a version; every download, endpoint and bundle states which one it came from. The
same version and format always produce the same bytes. Download a project ZIP, a VS Code
workspace or a Colab notebook, browse the generated files, or publish the agent as an API
endpoint with its own key. **Runtime** prepares the container build context and commands for
you to build and push yourself.

![Export](assets/screenshots/export.png)

### Marketplace

Four tested starting points: Document Assistant, Research Assistant, Customer Support
(asks before sending anything outside) and Data Analyst. Each card says what it needs.
The **Tools** tab lists the reviewed tool catalogue. When the server is connected to
MatrixHub, its catalogue appears too. Connecting outside MCP servers to an agent is not
available in this release.

![Marketplace](assets/screenshots/marketplace.png)

### Settings — models and account

OllaBridge is the preferred provider: connect the gateway on this computer, or pair with
OllaBridge Cloud. Add any OpenAI-compatible endpoint (a provider key, or a local server such
as Ollama), test it, and see which checks pass: connection, key, model list, compatibility,
streaming, tool calling. Keys are encrypted and never shown again.

**Hugging Face Inference Providers.** The **Hugging Face** preset in Add connection fills in
`https://router.huggingface.co/v1`; paste a Hugging Face token with the "Make calls to
Inference Providers" permission. Where Hugging Face sign-in may also grant inference
access (the Hugging Face Space), a **Hugging Face models** panel offers **Connect Hugging
Face models** instead: a separate consent on Hugging Face, with Reconnect and Disconnect.
Either way, requests are billed to that Hugging Face account and recommended models are
listed first.

![Model settings](assets/screenshots/settings-models.png)

### On a phone

The same app on a small screen. A 56 px top bar holds the menu button, the page or agent
name, and one action (New agent; New conversation in a chat). The menu button opens a
drawer from the left with every destination: New agent, Search, My agents, Marketplace,
Run and History, your recent agents, the developer tools (Pipeline, Test Lab, Export,
Runtime, Developer mode), and Settings, appearance and your account at the bottom. It
closes with Escape, a tap beside it, a swipe to the left or a choice, and gives focus back
to the menu button. Nothing is reserved at the bottom of the screen.

Inside an agent, its name in the top bar opens a menu with its tabs, its actions (Run,
Pipeline, Test Lab, Export) and its conversations. The chat is one scrolling thread with a
message box that grows as you type and stays above the keyboard; a button takes you back
to the latest message when you scroll up. Unsent text is kept per conversation, through
navigation and reloads. The open conversation is part of the address (`?c=`), so Back,
Forward and links work.

The pipeline opens as a list (the canvas pans with one finger and zooms with two), and
panels that sit side by side on a desktop stack. On touch screens buttons are 44 px tall
(small ones 40 px), and form fields use 16 px text so iOS Safari does not zoom in when you
type. Light and dark themes follow your choice or the system.

<img src="assets/screenshots/mobile-chat.png" alt="Chat on a phone" width="300"> <img src="assets/screenshots/mobile-drawer.png" alt="The navigation drawer on a phone" width="300">

## Simple and Developer mode

Simple mode (the default) shows plain language: steps, documents, what the agent may do.
**Developer mode** (switch at the bottom of the side bar, or in the drawer on a phone) adds the specification as JSON,
generated files, run ids, model calls, raw tool arguments and output, and token counts.

## For developers

- API types are generated from the backend's OpenAPI document — never edit
  `src/api/schema.ts` by hand: `bash scripts/dev/gen-api-types.sh`.
- `src/api/` — client (cookies, refresh, errors), endpoints, type names.
- `src/lib/` — session, preferences, data hooks (`useAsync`, `useAction`), the run stream
  (`useRunStream`, server-sent events with resume), formatting, specification editing.
- `src/components/ui/` — loading, empty, error and notice states, dialogs, forms, layout.
- `src/pages/` — one folder per area: `create`, `review`, `agents` (Projects), `agent` (the
  tabs), `pipeline`, `run`, `test` (Test Lab), `activity` (History), `marketplace`, `export`,
  `runtime`, `settings`.
- Checks: `bash scripts/dev/test.sh frontend` (type-check + build) and `npm run lint`.
- Browser tests: `e2e/web` (Playwright) drive the real backend with a scripted test-double
  model — see `e2e/web/serve.py`.

## Regenerating the screenshots

```bash
bash scripts/dev/test.sh frontend                      # build frontend/dist
uv pip install --python .venv/Scripts/python.exe playwright
.venv/Scripts/python.exe -m playwright install chromium
ollama pull qwen2.5:7b                                  # the default model
.venv/Scripts/python.exe scripts/dev/screenshots.py    # needs a model; default: local Ollama qwen2.5:7b
```

The script starts a temporary server, creates real content through the API (a tested
model connection, agents from the starter templates, a Document Assistant with this
repository's README, chats, a run and Test Lab cases), walks through the screens and saves
the PNGs here: the pipeline at 2x in light and dark for the README, the other desktop
screens at 1x and the phone at 2x. Answers come from the model, so each run
produces different text. Small local models sometimes answer without searching the
documents unless the question mentions them, so the script's questions name the README.
