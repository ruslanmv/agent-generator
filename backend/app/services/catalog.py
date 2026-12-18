"""What this server supports — shared by ``GET /api/v1/capabilities`` and MCP.

Static metadata derived from settings and the engine (frameworks, the reviewed tool
catalogue, limits, publish targets). Nothing user-specific.
"""

from __future__ import annotations

import os
from typing import Any

from agent_generator import __version__ as ENGINE_VERSION
from agent_generator.agent_runtime import RUNTIME_VERSION
from agent_generator.agent_runtime.knowledge import SUPPORTED_EXTENSIONS
from agent_generator.agent_runtime.tools import TOOL_CATALOG
from agent_generator.application.runtime_project import RUNNABLE_FRAMEWORK
from agent_generator.domain.capability_matrix import supported_modes, supports_mcp
from agent_generator.domain.project_spec import FrameworkChoice

from app import __version__
from app.settings import Settings


def isolation() -> str:
    if os.name == "posix":
        return (
            "Each run is a separate operating-system process with a scrubbed environment, "
            "a private temporary directory and CPU, memory and file-size limits. It is not a "
            "container or virtual-machine sandbox."
        )
    return (
        "Each run is a separate operating-system process with a scrubbed environment and a "
        "private temporary directory. Resource limits are not enforced on this operating system."
    )


def tool_catalog() -> list[dict[str, Any]]:
    """The reviewed tool catalogue with its permission flags."""
    return [
        {
            "name": tool.name,
            "title": tool.title,
            "description": tool.description,
            "parameters": tool.parameters,
            "returns": tool.returns,
            "network": tool.network,
            "writes": tool.writes,
            "requires_approval": tool.requires_approval,
            "needs_knowledge": tool.needs_knowledge,
            "credentials": list(tool.credentials),
            "restrictions": tool.restrictions,
        }
        for tool in TOOL_CATALOG.values()
    ]


_NOT_HERE = "{what} is not implemented on this server; {instead}"
_DOWNLOAD_AND = "download the project and {action}."


def _unavailable(
    target_id: str, name: str, description: str, category: str, what: str, action: str
) -> dict[str, Any]:
    return dict(
        id=target_id,
        name=name,
        description=description,
        category=category,
        available=False,
        reason=_NOT_HERE.format(what=what, instead=_DOWNLOAD_AND.format(action=action)),
    )


def publish_targets(execution: bool) -> list[dict[str, Any]]:
    """Every export and deployment target, and whether this server really does it."""
    return [
        dict(
            id="api",
            name="API endpoint",
            description="Call the agent over HTTPS with its own key. Calls run the version "
            "pinned when it was published.",
            category="hosted",
            available=execution,
            reason=None if execution else "Running agents is switched off on this server.",
        ),
        dict(
            id="download",
            name="Download project",
            description="A deterministic ZIP of the version's generated project, with its "
            "manifest. Runnable agents include source, tests and a Dockerfile.",
            category="download",
            available=True,
        ),
        dict(
            id="vscode",
            name="VS Code workspace",
            description="The project ZIP with .vscode settings, launch and task definitions "
            "and a .code-workspace file. Generated here; not opened in VS Code by this server.",
            category="download",
            available=True,
        ),
        dict(
            id="colab",
            name="Google Colab notebook",
            description="A notebook that writes the project files, installs dependencies and "
            "runs the project's tests. Generated here; not run in Colab by this server.",
            category="download",
            available=True,
        ),
        _unavailable(
            "github",
            "GitHub",
            "Push the project to a GitHub repository.",
            "repository",
            "Publishing to GitHub",
            "push it with git",
        ),
        _unavailable(
            "gitlab",
            "GitLab",
            "Push the project to a GitLab repository.",
            "repository",
            "Publishing to GitLab",
            "push it with git",
        ),
        dict(
            id="docker_registry",
            name="Container registry",
            description="Build an image from the project's Dockerfile and push it to a "
            "registry.",
            category="container",
            available=False,
            reason="This server has no isolated container build service and no registry "
            "connection, so it does not build or push images. Download the project (runnable "
            "agents include a Dockerfile) and build and push it with your own tools.",
        ),
        dict(
            id="huggingface",
            name="Hugging Face Spaces",
            description="Publish the generated agent (not Agent Generator) as a Space.",
            category="space",
            available=False,
            reason="Publishing to Hugging Face is not implemented on this server: it has no "
            "Hugging Face connection or token storage. The Export center shows what a Space "
            "needs and the git commands to push a bundle yourself.",
        ),
        _unavailable(
            "s3",
            "Amazon S3",
            "Upload the project archive to an S3 bucket.",
            "storage",
            "Uploading to Amazon S3",
            "upload it with your own tools",
        ),
        _unavailable(
            "azure_blob",
            "Azure Blob Storage",
            "Upload the project archive to an Azure storage container.",
            "storage",
            "Uploading to Azure Blob Storage",
            "upload it with your own tools",
        ),
        _unavailable(
            "gcs",
            "Google Cloud Storage",
            "Upload the project archive to a Cloud Storage bucket.",
            "storage",
            "Uploading to Google Cloud Storage",
            "upload it with your own tools",
        ),
        dict(
            id="watsonx_orchestrate",
            name="IBM watsonx Orchestrate",
            description="Import the agent definition into a watsonx Orchestrate tenant.",
            category="runtime",
            available=False,
            reason="Importing into watsonx Orchestrate is not implemented on this server. "
            "watsonx Orchestrate projects export an agent YAML that you import with IBM's "
            "orchestrate CLI; that import has not been verified against a live tenant.",
        ),
        dict(
            id="azure_ai",
            name="Azure AI Foundry",
            description="Deploy the agent to Azure AI Foundry.",
            category="runtime",
            available=False,
            reason="There is no Azure AI adapter in this release: no export format or "
            "deployment has been built or verified for it.",
        ),
        dict(
            id="homepilot",
            name="HomePilot",
            description="Install the agent into a local HomePilot runtime.",
            category="runtime",
            available=False,
            reason="There is no HomePilot runtime adapter in this release: no manifest, "
            "permission mapping or import has been built or verified for it.",
        ),
        dict(
            id="matrixhub",
            name="MatrixHub",
            description="List the agent in the MatrixHub catalogue.",
            category="catalogue",
            available=False,
            reason="Publishing to MatrixHub is not available in this release.",
        ),
        dict(
            id="mcp_wrapper",
            name="MCP agent wrapper",
            description="Expose the selected agent as an MCP server.",
            category="protocol",
            available=False,
            reason="A verified MCP wrapper for an agent is not implemented. The optional "
            "wrapper CrewAI, CrewAI Flow and ReAct exports can include is a plain HTTP "
            "endpoint (POST /invoke, no authentication), not an MCP protocol server.",
        ),
    ]


def framework(choice: FrameworkChoice) -> dict[str, Any]:
    runnable = choice == RUNNABLE_FRAMEWORK
    # The runnable LangGraph project is built by runtime_project, which has no wrapper;
    # the export-only Python generators append it when runtime.mcp_wrapper is set.
    wrapper = supports_mcp(choice.value) and not runnable
    reason: str | None = None
    if not wrapper:
        reason = (
            "The runnable LangGraph project does not include an HTTP wrapper; publish it as "
            "an API endpoint instead."
            if runnable
            else f"{choice.value} projects are YAML definitions; there is no code to wrap."
        )
    return dict(
        id=choice.value,
        support="run" if runnable else "export",
        artifact_modes=supported_modes(choice.value),
        # The platform's generators do not read artifact_mode yet: every mode of a
        # framework produces the same files.
        artifact_mode_applied=False,
        mcp_wrapper=wrapper,
        mcp_wrapper_reason=reason,
    )


def capabilities(settings: Settings) -> dict[str, Any]:
    """Everything ``CapabilitiesOut`` holds, as plain data (MCP reads a subset)."""
    execution = settings.worker_mode != "off"
    return {
        "version": __version__,
        "engine_version": ENGINE_VERSION,
        "runtime_version": RUNTIME_VERSION,
        "auth_mode": settings.auth_mode,
        "execution_enabled": execution,
        "isolation": isolation(),
        "frameworks": [framework(f) for f in FrameworkChoice],
        "tools": tool_catalog(),
        "knowledge_types": [e.lstrip(".") for e in SUPPORTED_EXTENSIONS],
        "publish_targets": publish_targets(execution),
        "container_builds": {
            "available": False,
            "reason": "This server has no isolated container build service, so it does not "
            "build, push or run images (and never exposes a Docker socket). Download the "
            "build context and run docker build yourself.",
        },
        "limits": {
            "max_agents": settings.max_agents_per_user,
            "max_runs_per_day": settings.max_runs_per_day,
            "max_concurrent_runs": settings.max_concurrent_runs_per_user,
            "max_upload_bytes": settings.max_upload_bytes,
            "max_knowledge_files": settings.max_knowledge_files_per_agent,
            "max_knowledge_bytes": settings.max_knowledge_bytes_per_agent,
            "max_input_chars": settings.max_input_chars,
            "run_timeout_seconds": settings.run_timeout_seconds_max,
        },
        "managed_models": settings.managed_llm_enabled,
        "local_models_allowed": settings.private_model_urls_allowed,
        "marketplace_available": settings.matrix_hub_url is not None,
    }
