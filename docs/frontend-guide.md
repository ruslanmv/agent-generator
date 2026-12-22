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

The side bar lists the everyday places first: **New agent**, **My agents**, **Templates**
and **History**. **Advanced tools** (Run, Pipeline, Test Lab, Export, Runtime) is a group
you can open or close; the app remembers your choice, and until you choose, the group is
open in Advanced mode and closed in Simple mode. The page you are on stays visible when
the group is closed. **Settings** is at the foot. The agent picker at the top keeps the
selected agent as you move between them, and <kbd>Ctrl</kbd> <kbd>K</kbd> opens a command
palette to jump anywhere. Addresses and <kbd>G</kbd> shortcuts are the same in both modes.
What changed, and where every feature now lives, is in
[product-refinement.md](product-refinement.md).

### New agent — describe the job

"What would you like to build?" One or two sentences are enough, or start from an
example (Research assistant, Customer support assistant, Document assistant, Code
reviewer, Data analyst) and edit it. Pick the model that should design the agent, or skip
it to get a simple draft from keyword rules (the review screen says which one you got).
**Advanced options** holds the planner choice. A Describe / Review / Use indicator shows
where you are.

![Create](assets/screenshots/create.png)

### Review — check before anything is saved

The draft shows the agent's name, model, framework, structure, agents, steps, tools and what
it is allowed to do, with the generated files and the checks. **Customize step by step**
walks through framework, agents and tasks, tools and memory, and safety and limits. Nothing
is stored until **Approve and create**; the stored version is exactly what you reviewed.
An agent that can run now opens in Chat; otherwise its overview says what to set up.

![Review](assets/screenshots/review.png)

### My agents

Every agent you own (your projects), with its state: ready, needs a model, export only
(frameworks that do not run in the app) or published. Search, filter and sort, as cards or
a list. Opening an agent goes to its chat when it can run now, to its code when it only
exports, and otherwise to its overview. Until you have connected a model, created an agent
and run it, an optional **Getting started** checklist (ticked from your real account) sits
at the top; **Hide** removes it, and Settings → General shows it again.

![My agents](assets/screenshots/projects.png)

### An agent

An agent's page has four everyday tabs: **Chat**, **Knowledge** (its documents),
**Configure** (name, model, secrets, publishing; the settings address) and **Code** (what
the download contains, how to run it, and the generated files). In Simple mode, **More**
holds the **Overview** (readiness, what it does, recent runs, permissions and limits,
version evidence), **Tools**, **Workflow**, **Versions** and **History** tabs, and the
Pipeline, Test Lab and Runtime tools; the header has **Run** and **Download code**. In
Advanced mode every tab and tool is shown. `/projects/<id>` is always the overview.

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

### Templates

Four tested starting points: Document Assistant, Research Assistant, Customer Support
(asks before sending anything outside) and Data Analyst. Each card says what it needs.
The **Tools** tab lists the reviewed tool catalogue. When the server is connected to
MatrixHub, its catalogue appears too. Connecting outside MCP servers to an agent is not
available in this release.

![Templates](assets/screenshots/marketplace.png)

### Settings — AI models and account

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
drawer from the left with every destination: New agent, Search, My agents, Templates and
History, your recent agents, **Advanced tools** (Run, Pipeline, Test Lab, Export, Runtime;
open or close it, remembered) with the Advanced mode switch, and Settings, appearance and
your account at the bottom. It
closes with Escape, a tap beside it, a swipe to the left or a choice, and gives focus back
to the menu button. Nothing is reserved at the bottom of the screen.

Inside an agent, its name in the top bar opens a menu with all its tabs, its actions (Run,
Pipeline, Test Lab, Download code, Runtime) and its conversations. The chat is one scrolling thread with a
message box that grows as you type and stays above the keyboard; a button takes you back
to the latest message when you scroll up. Unsent text is kept per conversation, through
navigation and reloads. The open conversation is part of the address (`?c=`), so Back,
Forward and links work.

The pipeline opens as a list (the canvas pans with one finger and zooms with two), and
panels that sit side by side on a desktop stack. On touch screens buttons are 44 px tall
(small ones 40 px), and form fields use 16 px text so iOS Safari does not zoom in when you
type. Light and dark themes follow your choice or the system.

<img src="assets/screenshots/mobile-chat.png" alt="Chat on a phone" width="300"> <img src="assets/screenshots/mobile-drawer.png" alt="The navigation drawer on a phone" width="300">

## Simple and Advanced mode

Simple mode (the default) shows plain language: steps, documents, what the agent may do,
with the advanced tools one click away. **Advanced mode** (switch at the bottom of the side
bar, in the drawer on a phone, in Settings → General, or <kbd>Ctrl</kbd> <kbd>.</kbd>) shows
every tool and tab up front, and adds the specification as JSON, ids and hashes, run ids,
model calls, raw tool arguments and output, and token counts. Both modes reach every page;
switching never changes a setting, an agent or what you may do, and keeps unsaved text. The
choice is stored per device (the stored preference is still called `developer`).

## Errors

When the server returns an error with a known code (no model chosen, the provider refused
the key, the model was not found, a rate limit, a model or OllaBridge that cannot be
reached, a model without tool calling...), the message says what happened in plain words
and links to the fix; on an agent's page **Configure model** opens that agent's model
choice. **Technical details** keeps the original message, the code, the HTTP status and the
request id. Other errors show the server's message as before. Nothing retries or switches
models on its own. The explanations are in `src/lib/errors.ts`.

## For developers

- API types are generated from the backend's OpenAPI document — never edit
  `src/api/schema.ts` by hand: `bash scripts/dev/gen-api-types.sh`.
- `src/api/` — client (cookies, refresh, errors), endpoints, type names.
- `src/lib/` — session, preferences, data hooks (`useAsync`, `useAction`), the run stream
  (`useRunStream`, server-sent events with resume), formatting, specification editing.
- `src/components/ui/` — loading, empty, error and notice states, dialogs, forms, layout.
- `src/lib/navigation.ts` — destinations, sidebar and drawer sections (`NAV_PRIMARY`,
  `NAV_ADVANCED`, `NAV_FOOTER`), agent tabs (`PROJECT_TABS`, `workspaceTabs`) and where
  opening an agent lands (`agentHome`). Labels can change; ids, paths and keys must not.
- `src/pages/` — one folder per area: `create`, `review`, `agents` (My agents), `agent` (the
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
