<p align="left">
  <img src="https://github.com/ruslanmv/agent-generator/blob/master/docs/images/logo.png" alt="agent-generator logo" width="280">
</p>

# agent-generator

**Build AI agents. Own your code. Run anywhere.**

Describe what you want to automate in plain language. agent-generator turns it into a working
agent you can test, run, publish as an API, or export as a normal Python project that is yours to keep.

[![PyPI](https://img.shields.io/pypi/v/agent-generator.svg)](https://pypi.org/project/agent-generator/)
[![Python](https://img.shields.io/pypi/pyversions/agent-generator.svg)](https://pypi.org/project/agent-generator/)
[![CI](https://github.com/ruslanmv/agent-generator/actions/workflows/ci.yml/badge.svg)](https://github.com/ruslanmv/agent-generator/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)
[![Standards: signed](https://img.shields.io/badge/standards-signed-22c878)](https://github.com/agent-matrix/matrix-definitions)
[![Demo](https://img.shields.io/badge/demo-Hugging%20Face-yellow)](https://huggingface.co/spaces/ruslanmv/agent-generator)
[![Powered by matrix-hub](https://img.shields.io/badge/powered%20by-matrix--hub-brightgreen)](https://github.com/agent-matrix/matrix-hub)

![Describe the job: "What would you like to automate?"](docs/assets/screenshots/create.png)

| Review before anything is saved | Chat with answers from your documents | Test any model connection |
|---|---|---|
| ![Review](docs/assets/screenshots/review.png) | ![Chat](docs/assets/screenshots/chat.png) | ![Models](docs/assets/screenshots/settings-models.png) |

Screenshots from a real server with a local model (Ollama, `qwen2.5:3b`). More in the
[web app guide](docs/frontend-guide.md).

---

## How it works

**Describe → Generate → Configure → Test → Run → Publish or Export**

1. **Describe** the job in one or two sentences, or start from a template.
2. **Generate.** A model (or simple built-in rules, if you choose) drafts an agent specification.
   You review and edit it before anything is saved.
3. **Configure** the model, documents and tools.
4. **Test and run** the agent. Answers stream in live, with sources for answers taken from your documents.
5. **Publish or export.** Call it through an API key, or download the full project.

<p align="center"><img src="docs/images/how-it-works-generation.svg" alt="agent-generator pipeline: idea → planner (1 LLM call) → validated ProjectSpec → deterministic templates → safety scan → runnable project" width="100%"></p>

The specification you approve is stored exactly as you approved it, as an immutable version.
Every run records which version it used. Code is rendered from that specification by templates
(it is never pasted from model output), so the same specification always produces the same project.

---

## Quick start

### Web app (self-hosted)

```bash
git clone https://github.com/ruslanmv/agent-generator.git && cd agent-generator
make install      # Python engine + backend + web app
make start        # backend on :8000, web app on :5173
```

Open <http://localhost:5173>. The API reference is at <http://localhost:8000/api/docs>.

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
| **Data Analyst** | Describes and queries your CSV tables and explains the results. |

---

## Models

Choose one of these per agent. There is no silent fallback: if the model you chose fails, you
see the error. The agent never switches to a different model.

- **Managed:** models the server operator provides.
- **Your own API key:** any OpenAI-compatible endpoint.
- **Local:** Ollama or any local OpenAI-compatible server.
- **OllaBridge:** pair with OllaBridge Cloud or your own OllaBridge server using a pairing code.

Every connection has a **Test** button. It checks the connection, authentication, available
models, chat, streaming and tool calling against the real endpoint.

---

## Own your code

**Export** downloads a ZIP with a normal Python project: `README.md`, `pyproject.toml`,
`.env.example`, source code, tests, version constraints, a `Dockerfile`, an `agent.manifest.json`
with checksums, and a validation report. It contains no secrets and runs without this platform:

```bash
pip install -c constraints.txt .
python -m my_agent run "your request here"
python -m my_agent chat
docker build -t my-agent . && docker run --rm --env-file .env my-agent run "your request"
```

**Publish** gives the agent an API endpoint with its own API key. The key is shown once and
can be rotated or revoked.

| Framework | In the app | Export |
|---|---|---|
| **LangGraph** | Run, test, publish | ✓ |
| **CrewAI · CrewAI Flow · WatsonX Orchestrate · ReAct** | Generate only | ✓ |

---

## Safety

| | |
|---|---|
| **No user code in the server** | Agents run a reviewed runtime from a declarative specification, in separate worker processes with time, step and tool-call limits. (These are separate processes, not container sandboxes.) |
| **Fixed tool catalogue** | Agents can only use tools from a reviewed list, with least-privilege permissions enforced in the runtime. |
| **Approval for sensitive actions** | External actions, such as sending a webhook, wait for your approval. |
| **Private by default** | Documents, runs and secrets belong to one account. Private-network addresses are blocked for tools. |
| **Secrets** | Encrypted at rest, never returned by the API, and never included in exports. |

The details, including known limitations, are in [docs/product-readiness/](docs/product-readiness).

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

- **Get started:** [Install](docs/installation.md) · [Usage](docs/usage.md) · [Frameworks](docs/frameworks.md) · [Web app tour](docs/frontend-guide.md)
- **Platform:** [Platform](docs/platform.md) · [Product readiness](docs/product-readiness) · [Helm chart](deploy/helm)
- **Matrix engine:** [HTTP API](docs/matrix-engine/http-api.md) · [Validation and repair](docs/matrix-engine/validation-and-repair.md) · [Compatibility](docs/matrix-engine/compatibility-matrix.md)

---

## Contributing

```bash
make install   # engine, backend and web app
make test      # engine, backend and web app checks
make lint      # ruff + black + isort
make help      # all targets
```

Issues and pull requests are welcome. Please run `make lint` and `make test` before opening a PR.

## License and author

Apache 2.0, see [LICENSE](LICENSE). Created and maintained by
**[Ruslan Magana Vsevolodovna](https://ruslanmv.com)**, author of the **Ruslan Magana Definitions**.
