"""Render a runnable agent project from an approved :class:`ProjectSpec`.

This is the generation path used for agents that the platform can actually execute. The
output is a complete, self-contained Python project:

    <name>/
        README.md
        pyproject.toml
        requirements.txt · constraints.txt
        .env.example
        Dockerfile · .dockerignore · .gitignore
        agent.manifest.json          checksums, spec hash, versions
        validation-report.json       what was checked, and the outcome
        src/<package>/
            __init__.py · __main__.py
            agent.spec.json          the locked specification
            runtime/                 vendored copy of agent_generator.agent_runtime
        tests/test_agent.py          offline smoke test (scripted model server)

Properties:

* **Deterministic.** The same spec and engine version produce byte-identical files — no
  timestamps, no environment lookups, no model calls.
* **No interpolation of user text into code.** User-controlled strings only ever land in JSON
  (``agent.spec.json``) or Markdown. Python files are fixed templates parameterised solely by
  the validated package name.
* **No credentials.** ``.env.example`` lists variable names with empty values.
"""

from __future__ import annotations

import ast
import hashlib
import keyword
import re
from pathlib import Path
from typing import Any

from agent_generator import __version__ as ENGINE_VERSION
from agent_generator.agent_runtime import RUNTIME_VERSION
from agent_generator.agent_runtime.tools import (
    TOOL_CATALOG,
    check_spec_tools,
    required_credentials,
)
from agent_generator.application.validation_service import validate_artifact, validate_spec
from agent_generator.artifacts.canonical import canonical_json, normalize_newlines
from agent_generator.domain.artifact_bundle import ArtifactBundle, GeneratedFile, ValidationIssue
from agent_generator.domain.project_spec import FrameworkChoice, ProjectSpec

#: The framework whose execution path is certified end to end.
RUNNABLE_FRAMEWORK = FrameworkChoice.LANGGRAPH
#: Bump when the project layout or any non-runtime template changes.
TEMPLATE_VERSION = "1"
#: Versions the runtime is tested against (written to ``constraints.txt``).
TESTED_DEPENDENCIES = {"langgraph": "1.3.4", "pypdf": "6.21.4"}
MANIFEST_PATH = "agent.manifest.json"
VALIDATION_REPORT_PATH = "validation-report.json"

_RUNTIME_DIR = Path(__file__).resolve().parent.parent / "agent_runtime"


class SpecNotRunnable(ValueError):
    """The specification cannot be rendered as a runnable project."""

    def __init__(self, errors: list[str]) -> None:
        super().__init__("; ".join(errors))
        self.errors = errors


def package_name(spec: ProjectSpec) -> str:
    """Importable package name derived from the project slug."""
    name = re.sub(r"[^a-z0-9_]", "_", spec.name.lower().replace("-", "_")).strip("_")
    name = re.sub(r"_+", "_", name) or "agent"
    if name[0].isdigit() or keyword.iskeyword(name):
        name = f"agent_{name}"
    return name[:60]


def spec_document(spec: ProjectSpec) -> dict[str, Any]:
    """The specification as plain JSON data (the runtime's input)."""
    return spec.model_dump(mode="json")


def spec_canonical_json(spec: ProjectSpec) -> str:
    return canonical_json(spec_document(spec))


def spec_hash(spec: ProjectSpec) -> str:
    """Content address of a specification: ``sha256:<hex>`` of its canonical JSON."""
    return "sha256:" + hashlib.sha256(spec_canonical_json(spec).encode("utf-8")).hexdigest()


def check_runnable(spec: ProjectSpec) -> tuple[list[str], list[str]]:
    """Return ``(errors, warnings)`` for running ``spec`` on the certified runtime."""
    errors: list[str] = []
    warnings: list[str] = []
    if spec.framework != RUNNABLE_FRAMEWORK:
        errors.append(
            f"Framework '{spec.framework.value}' can be exported but not run here. "
            f"Runnable agents use '{RUNNABLE_FRAMEWORK.value}'."
        )
    result = validate_spec(spec)
    errors.extend(result.errors)
    warnings.extend(result.warnings)
    tool_errors, tool_warnings = check_spec_tools(spec_document(spec))
    errors.extend(tool_errors)
    warnings.extend(tool_warnings)
    return errors, warnings


def _vendored_runtime() -> dict[str, str]:
    """Runtime source files keyed by path relative to the runtime package."""
    files: dict[str, str] = {}
    for path in sorted(_RUNTIME_DIR.rglob("*.py")):
        if "__pycache__" in path.parts:
            continue
        relative = path.relative_to(_RUNTIME_DIR).as_posix()
        files[relative] = normalize_newlines(path.read_text(encoding="utf-8"))
    if "runner.py" not in files:  # pragma: no cover - packaging error
        raise RuntimeError(f"agent runtime sources not found at {_RUNTIME_DIR}")
    return files


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# ── File templates ───────────────────────────────────────────────────


def _pyproject(spec: ProjectSpec, package: str) -> str:
    description = canonical_json(spec.description.replace("\n", " ")[:200]).strip()
    return f"""[build-system]
requires = ["setuptools>=68"]
build-backend = "setuptools.build_meta"

[project]
name = "{spec.name}"
version = "0.1.0"
description = {description}
readme = "README.md"
requires-python = ">=3.10"
dependencies = [
  "langgraph>=1.1,<2",
]

[project.optional-dependencies]
pdf = ["pypdf>=4,<7"]

[project.scripts]
{spec.name} = "{package}.runtime.cli:main"

[tool.setuptools.packages.find]
where = ["src"]

[tool.setuptools.package-data]
{package} = ["agent.spec.json"]
"""


def _requirements(spec: ProjectSpec) -> str:
    lines = ["langgraph>=1.1,<2"]
    if spec.knowledge.enabled:
        lines.append("pypdf>=4,<7  # only needed to ingest PDF files")
    return "\n".join(lines) + "\n"


def _constraints() -> str:
    lines = [
        "# Versions this agent's runtime was tested with.",
        "# pip install -c constraints.txt .",
    ]
    lines += [f"{name}=={version}" for name, version in sorted(TESTED_DEPENDENCIES.items())]
    return "\n".join(lines) + "\n"


def _env_example(spec: ProjectSpec) -> str:
    lines = [
        "# Copy to .env and fill in. Never commit the .env file.",
        "",
        "# Model connection (any OpenAI-compatible endpoint).",
        "#   OpenAI:        https://api.openai.com/v1",
        "#   Local Ollama:  http://localhost:11434/v1",
        "AGENT_LLM_BASE_URL=",
        "AGENT_LLM_API_KEY=",
        f"AGENT_LLM_MODEL={spec.llm.model}",
    ]
    credentials = required_credentials(spec_document(spec))
    if credentials:
        lines += ["", "# Secrets required by this agent's tools."]
        lines += [f"{name}=" for name in credentials]
    return "\n".join(lines) + "\n"


def _dockerfile(package: str) -> str:
    return f"""FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app

COPY pyproject.toml README.md constraints.txt ./
COPY src ./src
RUN pip install --no-cache-dir -c constraints.txt ".[pdf]"

# Run as an unprivileged user; /data holds the knowledge base.
RUN useradd --create-home --uid 10001 agent && mkdir /data && chown agent /data
USER agent
WORKDIR /data

ENTRYPOINT ["python", "-m", "{package}"]
CMD ["info"]
"""


def _readme(spec: ProjectSpec, package: str) -> str:
    doc = spec_document(spec)
    tool_lines = []
    for tool in spec.tools:
        definition = TOOL_CATALOG.get(tool.template)
        if definition is None:
            continue
        flags = []
        if definition.network:
            flags.append("network")
        if definition.writes:
            flags.append("writes externally")
        if definition.requires_approval or tool.id in spec.permissions.require_approval:
            flags.append("needs approval")
        suffix = f" _({', '.join(flags)})_" if flags else ""
        tool_lines.append(f"- **{tool.id}** — {definition.title}{suffix}")
    credentials = required_credentials(doc)
    agents = "\n".join(f"- **{a.role}** (`{a.id}`) — {a.goal}" for a in spec.agents)
    tasks = "\n".join(
        f"{i}. `{t.id}` → `{t.agent_id}`"
        + (f" (after {', '.join(t.depends_on)})" if t.depends_on else "")
        for i, t in enumerate(spec.tasks, start=1)
    )
    knowledge = ""
    if spec.knowledge.enabled:
        knowledge = f"""
## Add your documents

```bash
python -m {package} ingest ./my-documents        # .txt .md .csv .pdf
```

Documents are indexed locally into `./knowledge/`. Nothing is uploaded anywhere.
PDF files need the optional extra: `pip install ".[pdf]"`.
"""
    secrets = ""
    if credentials:
        secrets = (
            "\nThis agent's tools also need: " + ", ".join(f"`{c}`" for c in credentials) + ".\n"
        )
    return f"""# {spec.name}

{spec.description}

This is a runnable AI agent. The code is yours: it has no dependency on the service that
generated it.

## Run it

```bash
python -m venv .venv && . .venv/bin/activate      # Windows: .venv\\Scripts\\activate
pip install -c constraints.txt .
cp .env.example .env                              # then fill in the model connection
python -m {package} run "your request here"
python -m {package} chat                          # interactive
```

`.env` needs an OpenAI-compatible endpoint:

| Variable | Example |
|---|---|
| `AGENT_LLM_BASE_URL` | `https://api.openai.com/v1` or `http://localhost:11434/v1` |
| `AGENT_LLM_API_KEY` | your key (leave empty for a local model) |
| `AGENT_LLM_MODEL` | `{spec.llm.model}` |
{secrets}{knowledge}
## What it does

Agents:

{agents}

Workflow (runs on LangGraph; independent steps run in parallel):

{tasks}

Tools:

{chr(10).join(tool_lines) if tool_lines else "- none"}

Limits: {spec.limits.max_steps} model turns per step, {spec.limits.max_tool_calls} tool calls
per run. Network access: {"allowed" if spec.permissions.network else "not allowed"}.
External writes: {"allowed" if spec.permissions.external_write else "not allowed"}.

## Docker

```bash
docker build -t {spec.name} .
docker run --rm --env-file .env -v "$PWD/knowledge:/data/knowledge" {spec.name} run "your request"
```

## Test

```bash
python -m unittest discover -s tests -v
```

The test starts a small scripted model server on localhost, so it needs no credentials and
no network. It checks that the workflow, tools and permissions behave — not model quality.

## Files

| Path | Purpose |
|---|---|
| `src/{package}/agent.spec.json` | The agent's configuration. Edit it to change behaviour. |
| `src/{package}/runtime/` | The runtime (model client, tools, workflow). Plain Python. |
| `agent.manifest.json` | Checksums of every file and the configuration hash. |
| `validation-report.json` | Checks performed when the project was generated. |

Generated by agent-generator {ENGINE_VERSION} (runtime {RUNTIME_VERSION}).
"""


_INIT_TEMPLATE = '''"""{name} — a generated AI agent."""

from .runtime import RUNTIME_VERSION

__all__ = ["RUNTIME_VERSION"]
'''

_MAIN_TEMPLATE = '''"""``python -m {package}`` entry point."""

from .runtime.cli import main

if __name__ == "__main__":
    raise SystemExit(main())
'''

_TEST_TEMPLATE = '''"""Offline smoke test for this agent.

A scripted model server on localhost stands in for the real model (it is a test double: it
returns a fixed reply). The test verifies that the specification loads, the workflow runs
every step on LangGraph, usage is recorded and the tool catalogue matches the spec.
"""

import json
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from {package}.runtime.events import ListSink  # noqa: E402
from {package}.runtime.llm import ChatClient  # noqa: E402
from {package}.runtime.runner import load_spec, run_agent  # noqa: E402
from {package}.runtime.tools import TOOL_CATALOG, check_spec_tools  # noqa: E402

REPLY = "Scripted reply from the test model."


class _ScriptedModel(BaseHTTPRequestHandler):
    def do_POST(self):  # noqa: N802 - http.server API
        length = int(self.headers.get("Content-Length") or 0)
        json.loads(self.rfile.read(length) or b"{{}}")
        body = json.dumps(
            {{
                "model": "scripted",
                "choices": [
                    {{"index": 0, "message": {{"role": "assistant", "content": REPLY}}, "finish_reason": "stop"}}
                ],
                "usage": {{"prompt_tokens": 11, "completion_tokens": 7, "total_tokens": 18}},
            }}
        ).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):  # silence
        pass


class AgentSmokeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), _ScriptedModel)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base_url = "http://127.0.0.1:%d/v1" % cls.server.server_address[1]
        cls.spec = load_spec()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_spec_is_runnable(self):
        errors, _warnings = check_spec_tools(self.spec)
        self.assertEqual(errors, [])
        for tool in self.spec.get("tools", []):
            self.assertIn(tool["template"], TOOL_CATALOG)

    def test_workflow_runs_every_task(self):
        sink = ListSink()
        client = ChatClient(self.base_url, "scripted", max_retries=0)
        result = run_agent(self.spec, "Smoke test request.", client=client, sink=sink)
        task_ids = [t["id"] for t in self.spec["tasks"]]
        self.assertEqual(sorted(result["task_outputs"]), sorted(task_ids))
        self.assertIn(REPLY, result["output"])
        self.assertEqual(result["usage"]["model_calls"], len(task_ids))
        self.assertTrue(result["usage"]["measured"])
        self.assertEqual(len(sink.of_type("task_finished")), len(task_ids))

    def test_empty_input_is_rejected(self):
        from {package}.runtime.executor import RunError

        client = ChatClient(self.base_url, "scripted", max_retries=0)
        with self.assertRaises(RunError):
            run_agent(self.spec, "   ", client=client)


if __name__ == "__main__":
    unittest.main()
'''

_GITIGNORE = """.env
.venv/
__pycache__/
*.pyc
*.egg-info/
build/
dist/
knowledge/
"""

_DOCKERIGNORE = """.env
.venv/
.git/
__pycache__/
*.egg-info/
knowledge/
tests/
"""


def build_runtime_project(spec: ProjectSpec) -> ArtifactBundle:
    """Render the runnable project for ``spec``.

    Raises :class:`SpecNotRunnable` when the spec cannot run on the certified runtime.
    """
    errors, warnings = check_runnable(spec)
    if errors:
        raise SpecNotRunnable(errors)

    package = package_name(spec)
    files: dict[str, str] = {
        "README.md": _readme(spec, package),
        "pyproject.toml": _pyproject(spec, package),
        "requirements.txt": _requirements(spec),
        "constraints.txt": _constraints(),
        ".env.example": _env_example(spec),
        "Dockerfile": _dockerfile(package),
        ".dockerignore": _DOCKERIGNORE,
        ".gitignore": _GITIGNORE,
        f"src/{package}/__init__.py": _INIT_TEMPLATE.format(name=package),
        f"src/{package}/__main__.py": _MAIN_TEMPLATE.format(package=package),
        f"src/{package}/agent.spec.json": spec_canonical_json(spec),
        "tests/test_agent.py": _TEST_TEMPLATE.format(package=package),
    }
    for relative, content in _vendored_runtime().items():
        files[f"src/{package}/runtime/{relative}"] = content
    files = {path: normalize_newlines(content) for path, content in files.items()}

    # ── validation ───────────────────────────────────────────────
    checks: list[dict[str, str]] = [
        {"name": "specification schema", "status": "passed"},
        {"name": "task graph (references, cycles)", "status": "passed"},
        {"name": "tool catalogue and permissions", "status": "passed"},
    ]
    syntax_errors: list[ValidationIssue] = []
    for path, content in files.items():
        if path.endswith(".py"):
            try:
                ast.parse(content)
            except SyntaxError as exc:  # pragma: no cover - templates are tested
                syntax_errors.append(
                    ValidationIssue(level="error", message=f"{path}: line {exc.lineno}: {exc.msg}")
                )
    checks.append({"name": "python syntax", "status": "failed" if syntax_errors else "passed"})
    secret_leaks = [
        path for path, content in files.items() if path == ".env.example" and _has_values(content)
    ]
    checks.append(
        {"name": "no credentials in output", "status": "failed" if secret_leaks else "passed"}
    )

    bundle = ArtifactBundle(
        files=[
            GeneratedFile(path=path, content=content, language=_language(path))
            for path, content in sorted(files.items())
        ],
        warnings=[ValidationIssue(level="warning", message=w) for w in warnings],
        errors=syntax_errors
        + [ValidationIssue(level="error", message=f"{p}: contains a value") for p in secret_leaks],
    )
    bundle = validate_artifact(bundle)
    checks.append(
        {
            "name": "static code scan (forbidden calls)",
            "status": "passed" if bundle.valid else "failed",
        }
    )

    report = {
        "valid": bundle.valid,
        "checks": checks,
        "errors": [e.message for e in bundle.errors],
        "warnings": [w.message for w in bundle.warnings],
        "note": (
            "Static checks only. They do not replace runtime isolation: tool permissions, "
            "approvals and budgets are enforced by the runtime when the agent runs."
        ),
    }
    files[VALIDATION_REPORT_PATH] = canonical_json(report)

    manifest: dict[str, Any] = {
        "schema": "agent-manifest/1",
        "name": spec.name,
        "package": package,
        "framework": spec.framework.value,
        "runnable": True,
        "spec_hash": spec_hash(spec),
        "engine_version": ENGINE_VERSION,
        "runtime_version": RUNTIME_VERSION,
        "template_version": TEMPLATE_VERSION,
        "entrypoint": f"python -m {package}",
        "required_env": ["AGENT_LLM_BASE_URL", "AGENT_LLM_MODEL"],
        "optional_env": ["AGENT_LLM_API_KEY"],
        "tool_secrets": required_credentials(spec_document(spec)),
        "tools": [{"id": t.id, "template": t.template} for t in spec.tools],
        "tested_dependencies": dict(sorted(TESTED_DEPENDENCIES.items())),
        "files": {path: "sha256:" + _sha256(content) for path, content in sorted(files.items())},
    }
    files[MANIFEST_PATH] = canonical_json(manifest)

    bundle.files = [
        GeneratedFile(path=path, content=content, language=_language(path))
        for path, content in sorted(files.items())
    ]
    bundle.manifest = {**manifest, "diagram": _mermaid(spec), "validation": report}
    return bundle


def _has_values(env_text: str) -> bool:
    """True when an env template assigns a non-default value (a possible credential)."""
    for line in env_text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, _, value = stripped.partition("=")
        if value and key != "AGENT_LLM_MODEL":
            return True
    return False


def _language(path: str) -> str:
    suffix = Path(path).suffix.lower()
    return {
        ".py": "python",
        ".json": "json",
        ".md": "markdown",
        ".toml": "toml",
        ".txt": "text",
    }.get(suffix, "text")


def _mermaid(spec: ProjectSpec) -> str:
    lines = ["graph TD"]
    for task in spec.tasks:
        label = task.description[:60].replace('"', "'")
        lines.append(f'    {task.id}["{label}"]')
    for task in spec.tasks:
        for dep in task.depends_on:
            lines.append(f"    {dep} --> {task.id}")
    return "\n".join(lines)


def verify_manifest(files: dict[str, str]) -> list[str]:
    """Return the paths whose content no longer matches ``agent.manifest.json``."""
    import json

    if MANIFEST_PATH not in files:
        return [MANIFEST_PATH]
    try:
        recorded = json.loads(files[MANIFEST_PATH]).get("files", {})
    except ValueError:
        return [MANIFEST_PATH]
    mismatched = [
        path
        for path, digest in recorded.items()
        if path not in files or "sha256:" + _sha256(files[path]) != digest
    ]
    extra = [p for p in files if p not in recorded and p != MANIFEST_PATH]
    return sorted(mismatched + extra)


__all__ = [
    "MANIFEST_PATH",
    "RUNNABLE_FRAMEWORK",
    "SpecNotRunnable",
    "TEMPLATE_VERSION",
    "VALIDATION_REPORT_PATH",
    "build_runtime_project",
    "check_runnable",
    "package_name",
    "spec_canonical_json",
    "spec_document",
    "spec_hash",
    "verify_manifest",
]
