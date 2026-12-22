<div align="center">

<img src="docs/images/logo.png" alt="agent-generator logo" width="220">

# agent-generator

**Build AI agents. Own your code. Run anywhere.**

Describe a job in plain language. agent-generator drafts the agent, lets you shape it on a
visual pipeline, test it against a real model, and hands you a normal Python project that is
yours to keep.

[![PyPI](https://img.shields.io/pypi/v/agent-generator.svg)](https://pypi.org/project/agent-generator/)
[![Python](https://img.shields.io/pypi/pyversions/agent-generator.svg)](https://pypi.org/project/agent-generator/)
[![CI](https://github.com/ruslanmv/agent-generator/actions/workflows/ci.yml/badge.svg)](https://github.com/ruslanmv/agent-generator/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)
[![Standards: signed](https://img.shields.io/badge/standards-signed-22c878)](https://github.com/agent-matrix/matrix-definitions)
[![Demo](https://img.shields.io/badge/demo-Hugging%20Face-yellow)](https://huggingface.co/spaces/ruslanmv/agent-generator)
[![Powered by matrix-hub](https://img.shields.io/badge/powered%20by-matrix--hub-brightgreen)](https://github.com/agent-matrix/matrix-hub)

[Quick start](#quick-start) · [Studio tour](#a-tour-of-the-studio) · [How it works](#how-it-works) · [Models](#models) · [Own your code](#own-your-code) · [Docs](#documentation)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/pipeline-dark.png">
  <img src="docs/assets/screenshots/pipeline.png" alt="The Studio's pipeline editor: the model, input, step, agent and its tools on a canvas, with the project inspector and a validation bar that reports no problems">
</picture>

<p align="center"><sub>The pipeline editor. The screenshots on this page come from <a href="scripts/dev/screenshots.py">a script</a> that starts a real server, creates agents through the API and drives the app with a local model; the answers are the model's own.</sub></p>

---

## Why agent-generator

<table>
<tr>
<td width="33%" valign="top">

**Describe, don't scaffold**<br>
One or two sentences are enough. A model you choose drafts the agent; you review every
field before anything is saved.

</td>
<td width="33%" valign="top">

**See and shape the pipeline**<br>
Steps, agents, tools and limits on a canvas or as a list. Problems show as you edit, the
server checks again, and saving creates a new immutable version.

</td>
<td width="33%" valign="top">

**Test against real models**<br>
Run with a live console and trace, then pin behaviour with Test Lab cases that the server
evaluates on fresh runs.

</td>
</tr>
<tr>
<td valign="top">

**Your model, no surprises**<br>
OllaBridge, Ollama or any OpenAI-compatible endpoint. If the model you chose fails, you see
the error: the agent never switches models.

</td>
<td valign="top">

**Safe by construction**<br>
No user code runs on the server. Tools come from a reviewed catalogue, and outside actions
wait for a person's approval.

</td>
<td valign="top">

**Yours to keep**<br>
Export a normal Python project with tests and a Dockerfile, or publish an API endpoint
with its own key. Same version, same bytes.

</td>
</tr>
</table>

---

## A tour of the Studio

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/assets/screenshots/create.png" alt="New agent: the Describe, Review and Use stages, a description box with the chosen model on a chip, and example starting points">
<p><b>New agent.</b> Describe the job and pick the model that should design the agent.</p>
</td>
<td width="50%" valign="top">
<img src="docs/assets/screenshots/review.png" alt="Review your agent: name, connection, model, framework, agents and steps, with tabs for generated files, checks and the specification">
<p><b>Review.</b> Check the name, model, steps, tools and permissions, plus the generated files and checks. Nothing is saved until you create it.</p>
</td>
</tr>
<tr>
<td valign="top">
<img src="docs/assets/screenshots/run.png" alt="Run: the answer with its source, a live console of events, and a summary with measured tokens and a trace of the agent's steps">
<p><b>Run.</b> Answers stream into a live console. The trace shows every step and tool call, the sources cited and the measured token usage.</p>
</td>
<td valign="top">
<img src="docs/assets/screenshots/test-lab.png" alt="Test Lab: saved test cases with their assertions and pass or fail results">
<p><b>Test Lab.</b> Save cases with assertions about the output, citations, tools, time and tokens. Each one is a fresh, real run, evaluated on the server.</p>
</td>
</tr>
<tr>
<td valign="top">
<img src="docs/assets/screenshots/history.png" alt="History: a table of runs, chats and tests with status, version, duration, tokens and tool calls">
<p><b>History.</b> Every run, chat, test and API call of your agents, with its trace and measured usage.</p>
</td>
<td valign="top">
<img src="docs/assets/screenshots/export.png" alt="Export: downloads built from one immutable version, with its spec hash, artifact details and generation checks">
<p><b>Export.</b> Download a project ZIP, a VS Code workspace or a Colab notebook built from one immutable version, or publish it as an API endpoint.</p>
</td>
</tr>
<tr>
<td valign="top">
<img src="docs/assets/screenshots/settings-models.png" alt="Settings, AI models: OllaBridge as the preferred provider and a local Ollama connection whose six checks pass">
<p><b>AI models.</b> Connect OllaBridge, Ollama or any OpenAI-compatible endpoint and test it: connection, key, models, chat, streaming and tool calling.</p>
</td>
<td valign="top">
<img src="docs/assets/screenshots/projects.png" alt="My agents: cards for each agent with its state and version, with search, filters and sorting">
<p><b>My agents.</b> All your agents with their state: ready, needs a model, export only or published.</p>
</td>
</tr>
</table>

<details>
<summary><b>More screens</b>: agent overview, chat, documents, tools, templates and phone</summary>
<br>

| Agent overview | Chat with your documents |
|---|---|
| ![Agent overview: readiness, what it does, recent runs, next steps, permissions and limits](docs/assets/screenshots/overview.png) | ![Chat: the conversation list and a conversation with an agent running on a local model, with sources, copy and details under each reply](docs/assets/screenshots/chat.png) |
| **Documents** | **Tools and permissions** |
| ![Knowledge: an uploaded document, its passages, a search test and limits](docs/assets/screenshots/knowledge.png) | ![Tools: the reviewed tool catalogue with what each tool may do, and secrets](docs/assets/screenshots/tools.png) |
| **Templates** | **On a phone** |
| ![Templates: the four starter templates, with tabs for tools, MatrixHub and MCP servers](docs/assets/screenshots/marketplace.png) | <img src="docs/assets/screenshots/mobile-chat.png" alt="Chat on a phone: the menu button opens the navigation drawer, the agent's name opens its menu" width="260"> |

</details>

Light and dark themes, a command palette (<kbd>Ctrl</kbd> <kbd>K</kbd>), and an **Advanced**
mode that adds the specification as JSON, generated files, raw tool calls and run ids. The
[web app guide](docs/frontend-guide.md) walks through every screen.

---

## How it works

**Describe → Review → Shape → Test → Run → Publish or export**

1. **Describe** the job in a sentence or two, or start from a template.
2. **Review.** A model (or simple built-in rules, if you choose) drafts an agent
   specification. You check and edit it before anything is saved.
3. **Shape** the pipeline: steps, agents, model, documents, tools and limits.
4. **Test and run.** Answers stream in live, with sources for answers taken from your
   documents. Test Lab cases keep the behaviour in place as you change it.
5. **Publish or export.** Call it through an API key, or download the full project.

<p align="center"><img src="docs/images/how-it-works-generation.svg" alt="agent-generator pipeline: idea → planner (1 LLM call) → validated ProjectSpec → deterministic templates → safety scan → runnable project" width="100%"></p>

The specification you approve is stored exactly as you approved it, as an immutable version.
Every run, test and export records which version it used. Code is rendered from that
specification by templates (it is never pasted from model output), so the same version
always produces the same project.

---

## Quick start

### Web app (self-hosted)

```bash
git clone https://github.com/ruslanmv/agent-generator.git && cd agent-generator
make install      # Python engine + backend + web app
make start        # backend on :8000, web app on :5173
```

Open <http://localhost:5173>, then add a model in **Settings → AI models**. The API reference is
at <http://localhost:8000/api/docs>. To try it without installing anything, open the
[live demo](https://huggingface.co/spaces/ruslanmv/agent-generator).

### Command line

```bash
pip install agent-generator              # CLI, SDK and the mb CLI
pip install "agent-generator[runtime]"   # also run agents locally (LangGraph + PDF support)

# generate a project for your framework
agent-generator "Research team that finds papers and writes summaries" -f crewai -o team/

# no credentials? generate deterministically
agent-generator "Hello world agent" -f crewai --dry-run

# plan with a real model through OllaBridge or Ollama
export AGENTGEN_PROVIDER=ollabridge OLLABRIDGE_URL=http://127.0.0.1:11435 OLLABRIDGE_MODEL=qwen2.5:1.5b
agent-generator generate "Hello world agent that greets the user" -f crewai -p ollabridge --use-llm -o hello/
```

Python 3.10 or newer.

---

## Starter templates

| Template | What it does |
|---|---|
| **Document Assistant** | Answers questions from your PDF, TXT, Markdown and CSV files, with citations. |
| **Research Assistant** | Looks topics up on Wikipedia and public web pages and writes a short sourced briefing. |
| **Customer Support Assistant** | Answers from your help documents and asks for your approval before it escalates anything externally. |
| **Data Analyst** | Describes and queries your CSV tables and explains the results with real calculations. |

---

## Models

Choose one per agent. There is no silent fallback: if the model you chose fails, you see the
error. The agent never switches to a different model.

- **OllaBridge** (preferred): connect the OllaBridge gateway running on your computer, or
  pair with OllaBridge Cloud using a pairing code.
- **Local:** Ollama or any local OpenAI-compatible server.
- **Your own API key:** any OpenAI-compatible endpoint. Keys are encrypted and never shown again.
- **Managed:** models the server operator provides.

Every connection has a **Test** button. It checks the connection, authentication, available
models, chat, streaming and tool calling against the real endpoint.

---

## Own your code

**Export** builds everything from one immutable version: a project ZIP, a VS Code workspace or
a Colab notebook. The project is a normal Python package with `README.md`, `pyproject.toml`,
`.env.example`, source code, tests, version constraints, a `Dockerfile`, an
`agent.manifest.json` with checksums and a validation report. It contains no secrets and runs
without this platform:

```bash
pip install -c constraints.txt .
python -m my_agent run "your request here"
python -m my_agent chat
docker build -t my-agent . && docker run --rm --env-file .env my-agent run "your request"
```

**Publish** gives the agent an API endpoint with its own key. The key is shown once and can
be rotated or revoked. **Runtime** prepares the container build context and the commands; you
build and push the image with your own tools.

| Framework | In the app | Export |
|---|---|---|
| **LangGraph** | Run, test, publish | ✓ |
| **CrewAI · CrewAI Flow · ReAct · watsonx Orchestrate** | Generate only | ✓ |

---

## Safety

| | |
|---|---|
| **No user code in the server** | Agents run a reviewed runtime from a declarative specification, in separate worker processes with time, step and tool-call limits. (These are separate processes, not container sandboxes.) |
| **Fixed tool catalogue** | Agents can only use tools from a reviewed list, with least-privilege permissions enforced in the runtime. |
| **Approval for sensitive actions** | External actions, such as sending a webhook, wait for a person's approval. A declined action is not sent. |
| **Private by default** | Documents, runs and secrets belong to one account. Private-network addresses are blocked for tools. |
| **Secrets** | Encrypted at rest, never returned by the API, and never included in exports. |

The details, including known limitations, are in [docs/product-readiness/](docs/product-readiness).

---

## MCP gateway (preview)

An MCP client on your computer, such as an AI assistant or an IDE, can inspect the server and
plan, validate, create and export agents through the same services as the web app. It has ten
tools, from `agent_capabilities` to `agent_export`. The gateway is off by default: set
`AG_MCP_ENABLED=true` in local mode (it needs the backend's `mcp` extra), and it answers
loopback clients only at `/mcp`. It is tested with the MCP Python SDK client, but not yet
with assistant apps.

---

## Matrix Builder and the `mb` CLI

The same deterministic engine powers **[Matrix Builder](https://build.matrixhub.io)**: *give AI
coders a contract, not a prompt.* `mb` gives an AI coder (Claude Code, Codex, Cursor, GitPilot,
IBM Bob…) a locked blueprint, scoped batches and fail-closed validation. Every accepted change
becomes an immutable, versioned **Matrix Commit**, checked against the signed
**[Ruslan Magana Definitions](docs/matrix-engine/ruslan-magana-definitions.md)**.

<p align="center"><img src="docs/images/how-it-works-matrix.svg" alt="Matrix Builder mb loop: out-of-control prompt vs contract; blueprint → batch → prompt → AI coder → validate → Matrix Commit, with rejected→repair feedback and a versioned batch timeline" width="100%"></p>

```bash
mb init "A GitHub repo intelligence agent"   # idea → controlled blueprint
mb next "Add repo ingestion"                 # plan a scoped batch
mb prompt --coder claude-code                # contract-bound prompt
mb check backend/app/...                     # validate → Matrix Commit (exit 0 / 1 / 2)
```

From Python:

```python
from agent_generator import AgentGenerator
from agent_generator.contracts import IdeaRequest

engine = AgentGenerator()
blueprint = engine.generate_controlled_blueprint(IdeaRequest(idea="An AI app that analyzes GitHub repositories"))
report = engine.validate_ai_coder_patch("b1", repo_path="dist/out", blueprint=blueprint)
print(report.status)   # approved | needs-repair | rejected
```

Validated bundles can be published to **MatrixHub**. Guides: [`mb` CLI](docs/matrix-engine/mb-cli.md) ·
[Quickstart](docs/matrix-engine/quickstart.md) · [Engine API](docs/matrix-engine/public-engine-api.md).

---

## Documentation

- **Get started:** [Install](docs/installation.md) · [Usage](docs/usage.md) · [Frameworks](docs/frameworks.md) · [Web app guide](docs/frontend-guide.md)
- **Platform:** [Platform](docs/platform.md) · [Product readiness](docs/product-readiness) · [Deployment](docs/product-readiness/DEPLOYMENT.md) · [Security](docs/product-readiness/SECURITY.md) · [Helm chart](deploy/helm)
- **Matrix engine:** [HTTP API](docs/matrix-engine/http-api.md) · [Validation and repair](docs/matrix-engine/validation-and-repair.md) · [Compatibility](docs/matrix-engine/compatibility-matrix.md)

---

## Contributing

```bash
make install   # engine, backend and web app
make test      # engine, backend and web app checks
make lint      # ruff + black + isort
make help      # all targets
```

Issues and pull requests are welcome. Please run `make lint` and `make test` before opening a
PR. AI coders and people new to the code should start with [AGENTS.md](AGENTS.md).

## License and author

Apache 2.0, see [LICENSE](LICENSE). Created and maintained by
**[Ruslan Magana Vsevolodovna](https://ruslanmv.com)**, author of the **Ruslan Magana Definitions**.
