"""Download formats for one stored version: ZIP, VS Code workspace, Colab notebook, HF Space.

Every builder is a pure function of the version's stored files and a few validated options,
so the same version and format always produce byte-identical output: fixed timestamps,
sorted entries, sorted JSON keys. Nothing here reads the clock, the environment or the
network. Versions never contain secret values, and the templates written here list secret
*names* only.

What each format is — and is not:

* ``zip`` — the generated project exactly as stored (optionally with the document index).
* ``vscode`` — the same ZIP plus ``.vscode/`` settings, launch and task definitions and a
  ``<name>.code-workspace`` file. Generated, not opened in VS Code by this server.
* ``colab`` — a notebook that writes every project file with ``%%writefile``, installs the
  dependencies and runs the project's own tests. Generated, not run in Colab by this server.
* ``hf_space`` — the project plus Hugging Face Space front matter in ``README.md``. Only
  offered when the project's Dockerfile serves HTTP; a Docker Space needs a web server on
  its ``app_port``. Nothing is uploaded: the owner pushes the bundle with git.
"""

from __future__ import annotations

import io
import json
import re
import zipfile
from dataclasses import dataclass, field
from typing import Any, Literal

ExportFormat = Literal["zip", "vscode", "colab", "hf_space"]
FORMATS: tuple[ExportFormat, ...] = ("zip", "vscode", "colab", "hf_space")

#: Fixed timestamp so the same version always exports byte-identical archives.
ZIP_EPOCH = (2020, 1, 1, 0, 0, 0)
#: Largest notebook this server writes. The project files are embedded as text.
MAX_NOTEBOOK_BYTES = 4 * 1024 * 1024
#: Licence identifiers accepted for the Space front matter (Hugging Face licence ids).
LICENSE_PATTERN = r"^[a-z0-9][a-z0-9.\-]{0,39}$"

_NAMES: dict[ExportFormat, tuple[str, str]] = {
    "zip": (
        "Project ZIP",
        "The generated project exactly as stored for this version.",
    ),
    "vscode": (
        "VS Code workspace",
        "The project ZIP with .vscode settings, launch and task definitions and a "
        ".code-workspace file.",
    ),
    "colab": (
        "Colab notebook",
        "A notebook that writes the project files, installs the dependencies and runs the "
        "project's tests.",
    ),
    "hf_space": (
        "Hugging Face Space bundle",
        "The project with Space front matter (Docker SDK) in README.md, ready to push to a "
        "Space with git.",
    ),
}
_MEDIA: dict[ExportFormat, str] = {
    "zip": "application/zip",
    "vscode": "application/zip",
    "colab": "application/x-ipynb+json",
    "hf_space": "application/zip",
}
# %%writefile takes the path on its first line; keep to characters that need no quoting.
_SAFE_PATH = re.compile(r"^[A-Za-z0-9._@+/-]+$")
_EXPOSE = re.compile(r"^\s*EXPOSE\s+(\d{1,5})", re.IGNORECASE | re.MULTILINE)


class FormatUnavailable(Exception):
    """This version cannot be exported in the requested format (with the exact reason)."""

    def __init__(self, code: str, message: str, status: int = 422) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


@dataclass(frozen=True)
class StoredProject:
    """The parts of a stored version the builders need."""

    root: str
    number: int
    spec_hash: str
    framework: str
    runnable: bool
    files: dict[str, str]
    manifest: dict[str, Any] = field(default_factory=dict)

    @property
    def is_python(self) -> bool:
        return any(path.endswith(".py") for path in self.files)

    @property
    def package(self) -> str | None:
        """Importable package of a runnable project (``python -m <package>``)."""
        if not self.runnable:
            return None
        name = self.manifest.get("package")
        if isinstance(name, str) and f"src/{name}/__main__.py" in self.files:
            return name
        for path in sorted(self.files):
            parts = path.split("/")
            if len(parts) == 3 and parts[0] == "src" and parts[2] == "__main__.py":
                return parts[1]
        return None

    @property
    def main_script(self) -> str | None:
        """Entry script of an export-only Python project."""
        path = f"src/{self.root}/main.py"
        return path if path in self.files else None

    @property
    def has_tests(self) -> bool:
        return any(p.startswith("tests/") and p.endswith(".py") for p in self.files)

    @property
    def yaml_definition(self) -> str | None:
        for path in sorted(self.files):
            if "/" not in path and path.endswith((".yaml", ".yml")):
                return path
        return None


# ── names ────────────────────────────────────────────────────────────


def filename(project: StoredProject, fmt: ExportFormat) -> str:
    base = f"{project.root}-v{project.number}"
    return {
        "zip": f"{base}.zip",
        "vscode": f"{base}-vscode.zip",
        "colab": f"{base}.ipynb",
        "hf_space": f"{base}-hf-space.zip",
    }[fmt]


def media_type(fmt: ExportFormat) -> str:
    return _MEDIA[fmt]


def describe(fmt: ExportFormat) -> tuple[str, str]:
    return _NAMES[fmt]


# ── ZIP ──────────────────────────────────────────────────────────────


def zip_bytes(root: str, entries: dict[str, bytes]) -> bytes:
    """A deterministic ZIP: sorted entries under ``root/``, fixed timestamps and modes."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(entries):
            info = zipfile.ZipInfo(f"{root}/{path}", date_time=ZIP_EPOCH)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            archive.writestr(info, entries[path])
    return buffer.getvalue()


def _json(data: Any) -> str:  # noqa: ANN401 — arbitrary JSON
    return json.dumps(data, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


# ── VS Code ──────────────────────────────────────────────────────────


def vscode_files(project: StoredProject) -> dict[str, str]:
    """Workspace files added next to the project (paths relative to the project root)."""
    python = project.is_python
    docker = "Dockerfile" in project.files
    recommendations: list[str] = []
    if python:
        recommendations += ["ms-python.debugpy", "ms-python.python"]
    if project.yaml_definition:
        recommendations.append("redhat.vscode-yaml")
    if docker:
        recommendations.append("ms-azuretools.vscode-docker")
    recommendations.sort()

    settings: dict[str, Any] = {
        "files.exclude": {"**/*.egg-info": True, "**/__pycache__": True},
    }
    if python:
        settings["python.envFile"] = "${workspaceFolder}/.env"
    if project.has_tests:
        settings["python.testing.unittestEnabled"] = True
        settings["python.testing.pytestEnabled"] = False
        settings["python.testing.unittestArgs"] = ["-v", "-s", "tests", "-p", "test_*.py"]

    interpreter = "${command:python.interpreterPath}"
    tasks: list[dict[str, Any]] = []
    configurations: list[dict[str, Any]] = []
    inputs: list[dict[str, Any]] = []
    if python:
        tasks.append(
            {
                "label": "Create virtual environment",
                "type": "shell",
                "command": "python -m venv .venv",
                "problemMatcher": [],
            }
        )
    if project.package:
        package = project.package
        tasks.append(
            {
                "label": "Install project",
                "type": "shell",
                "command": interpreter,
                "args": ["-m", "pip", "install", "-c", "constraints.txt", "."],
                "problemMatcher": [],
            }
        )
        common = {
            "type": "debugpy",
            "request": "launch",
            "module": package,
            "cwd": "${workspaceFolder}",
            "envFile": "${workspaceFolder}/.env",
            "env": {"PYTHONPATH": "${workspaceFolder}/src"},
            "console": "integratedTerminal",
        }
        configurations = [
            {"name": "Agent: run once", **common, "args": ["run", "${input:request}"]},
            {"name": "Agent: chat", **common, "args": ["chat"]},
            {"name": "Agent: info", **common, "args": ["info"]},
        ]
        inputs = [
            {"id": "request", "type": "promptString", "description": "What should the agent do?"}
        ]
    elif python:
        if "requirements.txt" in project.files:
            tasks.append(
                {
                    "label": "Install requirements",
                    "type": "shell",
                    "command": interpreter,
                    "args": ["-m", "pip", "install", "-r", "requirements.txt"],
                    "problemMatcher": [],
                }
            )
        if project.main_script:
            configurations = [
                {
                    "name": "Run main.py",
                    "type": "debugpy",
                    "request": "launch",
                    "program": "${workspaceFolder}/" + project.main_script,
                    "cwd": "${workspaceFolder}",
                    "envFile": "${workspaceFolder}/.env",
                    "console": "integratedTerminal",
                }
            ]
    if project.has_tests:
        tasks.append(
            {
                "label": "Run tests",
                "type": "shell",
                "command": interpreter,
                "args": ["-m", "unittest", "discover", "-s", "tests", "-v"],
                "group": {"kind": "test", "isDefault": True},
                "problemMatcher": [],
            }
        )
    if docker:
        tasks.append(
            {
                "label": "Docker: build image",
                "type": "shell",
                "command": "docker",
                "args": ["build", "-t", f"{project.root}:v{project.number}", "."],
                "problemMatcher": [],
            }
        )

    files = {
        ".vscode/settings.json": _json(settings),
        ".vscode/extensions.json": _json({"recommendations": recommendations}),
        f"{project.root}.code-workspace": _json(
            {
                "extensions": {"recommendations": recommendations},
                "folders": [{"path": "."}],
                "settings": settings,
            }
        ),
    }
    if tasks:
        files[".vscode/tasks.json"] = _json({"version": "2.0.0", "tasks": tasks})
    if configurations:
        launch: dict[str, Any] = {"version": "0.2.0", "configurations": configurations}
        if inputs:
            launch["inputs"] = inputs
        files[".vscode/launch.json"] = _json(launch)
    return files


# ── Colab ────────────────────────────────────────────────────────────


def _lines(text: str) -> list[str]:
    return text.splitlines(keepends=True)


def _md(text: str) -> dict[str, Any]:
    return {"cell_type": "markdown", "metadata": {}, "source": _lines(text)}


def _code(text: str) -> dict[str, Any]:
    return {
        "cell_type": "code",
        "execution_count": None,
        "metadata": {},
        "outputs": [],
        "source": _lines(text),
    }


def colab_notebook(project: StoredProject) -> str:
    """A Jupyter notebook (nbformat 4.4) that recreates and tests the project."""
    if not project.is_python:
        raise FormatUnavailable(
            "format_not_supported",
            f"A {project.framework} project is an agent definition to import, not Python "
            "code, so there is nothing to install or test in a notebook. Download the ZIP.",
        )
    unsafe = sorted(path for path in project.files if not _SAFE_PATH.match(path))
    if unsafe:
        raise FormatUnavailable(
            "format_not_supported",
            "These file names cannot be written by a notebook cell: " + ", ".join(unsafe[:5]),
        )
    root = project.root
    env_names = [
        *project.manifest.get("required_env", []),
        *project.manifest.get("optional_env", []),
        *project.manifest.get("tool_secrets", []),
    ]
    cells: list[dict[str, Any]] = [
        _md(
            f"# {root} — version {project.number}\n"
            "\n"
            f"Generated by Agent Generator from version {project.number} of this agent "
            f"(specification `{project.spec_hash}`).\n"
            "\n"
            f"Running the cells below writes the project's {len(project.files)} files into "
            f"`{root}/`, installs its dependencies"
            + (" and runs its offline tests." if project.has_tests else ".")
            + " The notebook contains no secrets.\n"
            "\n"
            "This notebook was generated, not run: Agent Generator has not executed it in "
            "Google Colab.\n"
        ),
        _md("## 1. Write the project files\n"),
    ]
    directories = sorted({f"{root}/{p.rsplit('/', 1)[0]}" for p in project.files if "/" in p})
    cells.append(
        _code(
            "import os\n\n"
            + f"os.makedirs({json.dumps(root)}, exist_ok=True)\n"
            + "".join(f"os.makedirs({json.dumps(d)}, exist_ok=True)\n" for d in directories)
        )
    )
    for path in sorted(project.files):
        cells.append(_code(f"%%writefile {root}/{path}\n" + project.files[path]))

    cells.append(_md("## 2. Install the dependencies\n"))
    if project.package and "constraints.txt" in project.files:
        cells.append(_code(f"!cd {root} && pip install -q -c constraints.txt .\n"))
    elif "requirements.txt" in project.files:
        cells.append(_code(f"!cd {root} && pip install -q -r requirements.txt\n"))
    else:
        cells.append(_md("This project lists no dependencies.\n"))

    cells.append(_md("## 3. Run the tests\n"))
    if project.has_tests:
        cells.append(_code(f"!cd {root} && python -m unittest discover -s tests -v\n"))
    else:
        cells.append(_md("This project has no automated tests.\n"))

    run_lines = ["## 4. Run it with your model\n", "\n"]
    if env_names:
        run_lines += [
            "Set these environment variables first. In Colab, keep values in the notebook's "
            "Secrets panel and read them with `google.colab.userdata`; never paste a key "
            "into a cell you might share.\n",
            "\n",
            *[f"- `{name}`\n" for name in env_names],
            "\n",
        ]
    if project.package:
        run_lines.append(f'Then: `!cd {root} && python -m {project.package} run "your request"`\n')
    elif project.main_script:
        run_lines.append(f"Then: `!cd {root} && python {project.main_script}`\n")
    cells.append(_md("".join(run_lines)))

    notebook = {
        "cells": cells,
        "metadata": {
            "colab": {"name": filename(project, "colab"), "provenance": []},
            "kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"},
            "language_info": {"name": "python"},
        },
        "nbformat": 4,
        "nbformat_minor": 4,
    }
    text = json.dumps(notebook, indent=1, sort_keys=True, ensure_ascii=False) + "\n"
    size = len(text.encode("utf-8"))
    if size > MAX_NOTEBOOK_BYTES:
        raise FormatUnavailable(
            "export_too_large",
            f"The notebook would be {size // 1024} KB, over the "
            f"{MAX_NOTEBOOK_BYTES // (1024 * 1024)} MB limit for notebooks. Download the ZIP.",
            status=413,
        )
    return text


# ── Hugging Face Space ───────────────────────────────────────────────


def http_port(project: StoredProject) -> tuple[int | None, str | None]:
    """The port the project's container serves HTTP on, or why it does not.

    Read from the stored Dockerfile (``EXPOSE``). A Docker Space needs an HTTP server on
    its ``app_port``; a container that only runs a command line would never become ready.
    """
    dockerfile = project.files.get("Dockerfile")
    if dockerfile is None:
        if not project.is_python:
            return None, (
                f"A {project.framework} project is an agent definition (YAML) to import into "
                "its platform; it has no Dockerfile or server to run in a Space."
            )
        return None, (
            f"The generated {project.framework} project has no Dockerfile, and a Hugging Face "
            "Docker Space is built from one. Download the ZIP and add a Dockerfile and an "
            "HTTP server yourself."
        )
    match = _EXPOSE.search(dockerfile)
    if match is None:
        if project.package:
            return None, (
                "This project is a command-line program (python -m "
                f"{project.package} run | chat | ingest | info). Its Dockerfile starts no HTTP "
                "server and exposes no port, and a Hugging Face Docker Space must serve HTTP "
                "on its app_port, so this version cannot be packaged as a working Space."
            )
        return None, (
            "The project's Dockerfile exposes no port, and a Hugging Face Docker Space must "
            "serve HTTP on its app_port."
        )
    port = int(match.group(1))
    if not 1 <= port <= 65535:
        return None, f"The Dockerfile exposes an invalid port ({port})."
    return port, None


def hf_space_readme(project: StoredProject, port: int, license_id: str | None) -> str:
    """The project's README with Space configuration front matter prepended."""
    lines = [
        "---",
        f"title: {json.dumps(project.root)}",
        "sdk: docker",
        f"app_port: {port}",
    ]
    if license_id:
        lines.append(f"license: {license_id}")
    lines += ["---", "", ""]
    body = project.files.get("README.md", f"# {project.root}\n")
    return "\n".join(lines) + body


# ── availability ─────────────────────────────────────────────────────


def availability(project: StoredProject) -> dict[ExportFormat, str | None]:
    """``None`` when the format can be produced for this version, else the exact reason."""
    reasons: dict[ExportFormat, str | None] = {"zip": None, "vscode": None}
    try:
        colab_notebook(project)
        reasons["colab"] = None
    except FormatUnavailable as exc:
        reasons["colab"] = exc.message
    reasons["hf_space"] = http_port(project)[1]
    return reasons


__all__ = [
    "FORMATS",
    "LICENSE_PATTERN",
    "MAX_NOTEBOOK_BYTES",
    "ZIP_EPOCH",
    "ExportFormat",
    "FormatUnavailable",
    "StoredProject",
    "availability",
    "colab_notebook",
    "describe",
    "filename",
    "hf_space_readme",
    "http_port",
    "media_type",
    "vscode_files",
    "zip_bytes",
]
