"""Input and output models of the MCP tools (TOOL_CONTRACTS.md, v1 subset).

Inputs forbid unknown fields: a call that adds ``owner_id``, ``user_id``, a URL, a
path or ``"approved": true`` is rejected, not ignored. Outputs are minimal: ids,
hashes, redacted specifications and links to Studio built from the configured public
origin (``AG_PUBLIC_URL``) — never secrets, keys, archive bytes or documents.

Every output model can render a bounded plain-text fallback with :meth:`text`.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

MAX_TEXT = 4000

_ID = Field(min_length=1, max_length=64)


class ToolInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ToolOutput(BaseModel):
    def text(self) -> str:
        return self.model_dump_json()[:MAX_TEXT]


def _bounded(lines: list[str]) -> str:
    return "\n".join(lines)[:MAX_TEXT]


# ── inputs ───────────────────────────────────────────────────────────


class NoInput(ToolInput):
    pass


class ListModelsInput(ToolInput):
    connection_id: str | None = Field(
        default=None, max_length=64, description="Only this connection (required for refresh)."
    )
    refresh: bool = Field(
        default=False,
        description="Ask the provider for its live model list. Contacts the provider; off by "
        "default, when only stored information is returned.",
    )


class ListAgentsInput(ToolInput):
    cursor: str | None = Field(default=None, max_length=512, description="next_cursor of a page.")
    limit: int = Field(default=20, ge=1, le=100)
    query: str | None = Field(
        default=None, max_length=100, description="Filter by name/description."
    )


class GetAgentInput(ToolInput):
    agent_id: str = _ID
    version: int | None = Field(default=None, ge=1, description="Defaults to the current version.")


class PlanInput(ToolInput):
    goal: str | None = Field(
        default=None, min_length=1, max_length=8000, description="What the agent should do."
    )
    template_id: str | None = Field(
        default=None, max_length=64, description="Start from a starter template instead of a goal."
    )
    connection_id: str | None = Field(
        default=None, max_length=64, description="An owned model connection (agent_list_models)."
    )
    model: str | None = Field(default=None, max_length=128)
    planner: Literal["auto", "model", "rules"] = Field(
        default="auto",
        description="'model' designs with the chosen model and fails if it cannot; 'rules' "
        "drafts from keywords; 'auto' uses the model when connection_id and model are given, "
        "otherwise rules. The result always names the planner used.",
    )


class ValidateInput(ToolInput):
    draft_id: str = _ID


class CreateInput(ToolInput):
    draft_id: str = _ID
    approved_hash: str = Field(min_length=10, max_length=80, description="The draft's spec_hash.")
    approval_ref: str = Field(
        min_length=10,
        max_length=128,
        description="The reference a person received when approving the draft in Studio.",
    )
    idempotency_key: str = Field(
        min_length=8,
        max_length=128,
        pattern=r"^[A-Za-z0-9._:-]+$",
        description="Unique per intended creation. Retrying with the same key and arguments "
        "returns the same agent.",
    )


class ExportInput(ToolInput):
    agent_id: str = _ID
    version: int | None = Field(default=None, ge=1)


# ── shared output parts ──────────────────────────────────────────────


class ToolGrant(BaseModel):
    id: str
    template: str
    known: bool
    title: str
    network: bool
    writes: bool
    requires_approval: bool
    credentials: list[str]


class Permissions(BaseModel):
    network: bool
    external_write: bool
    require_approval: list[str]
    knowledge: bool


class ConnectionRef(BaseModel):
    id: str
    name: str
    kind: str


def _grants_line(tools: list[ToolGrant]) -> str:
    if not tools:
        return "Tools: none"
    parts = []
    for tool in tools:
        flags = [f for f, on in (("network", tool.network), ("writes", tool.writes)) if on]
        if tool.requires_approval:
            flags.append("needs approval")
        parts.append(tool.id + (f" ({', '.join(flags)})" if flags else ""))
    return "Tools: " + ", ".join(parts)


# ── outputs ──────────────────────────────────────────────────────────


class FrameworkInfo(BaseModel):
    """The same fields as ``GET /api/v1/capabilities`` reports for a framework."""

    id: str
    support: Literal["run", "export"]
    artifact_modes: list[str] = []
    #: Whether this server's generator changes its output when ``artifact_mode`` changes.
    artifact_mode_applied: bool = False
    #: Whether ``runtime.mcp_wrapper`` adds the (plain HTTP, not MCP) wrapper to the export.
    mcp_wrapper: bool = False
    mcp_wrapper_reason: str | None = None


class CatalogTool(BaseModel):
    name: str
    title: str
    description: str
    network: bool
    writes: bool
    requires_approval: bool
    needs_knowledge: bool
    credentials: list[str]


class Limits(BaseModel):
    max_agents: int
    max_runs_per_day: int
    max_concurrent_runs: int
    max_upload_bytes: int
    max_knowledge_files: int
    max_knowledge_bytes: int
    max_input_chars: int
    run_timeout_seconds: int


class GatewayInfo(BaseModel):
    milestone: str
    tools: list[str]
    #: Contract tools this server does not offer yet.
    not_implemented: list[str]
    draft_ttl_seconds: int


class CapabilitiesOutput(ToolOutput):
    server_version: str
    engine_version: str
    runtime_version: str
    execution_enabled: bool
    frameworks: list[FrameworkInfo]
    tools: list[CatalogTool]
    knowledge_types: list[str]
    limits: Limits
    gateway: GatewayInfo

    def text(self) -> str:
        run = [f.id for f in self.frameworks if f.support == "run"]
        export = [f.id for f in self.frameworks if f.support == "export"]
        return _bounded(
            [
                f"Agent Generator {self.server_version} (engine {self.engine_version}).",
                f"Runs here: {', '.join(run) or 'none'}. Export only: {', '.join(export)}.",
                f"Execution enabled: {self.execution_enabled}.",
                "Agent tools: " + ", ".join(t.name for t in self.tools) + ".",
                f"MCP tools ({self.gateway.milestone}): " + ", ".join(self.gateway.tools) + ".",
                "Not implemented yet: " + ", ".join(self.gateway.not_implemented) + ".",
            ]
        )


class TemplateTool(BaseModel):
    id: str
    title: str
    network: bool
    writes: bool
    requires_approval: bool


class TemplateRequires(BaseModel):
    knowledge: bool
    network: bool
    external_write: bool
    credentials: list[str]
    tools: list[TemplateTool]


class TemplateSummary(BaseModel):
    id: str
    name: str
    summary: str
    category: str
    capabilities: list[str]
    example_inputs: list[str]
    requires: TemplateRequires


class TemplatesOutput(ToolOutput):
    templates: list[TemplateSummary]

    def text(self) -> str:
        return _bounded(
            [f"{len(self.templates)} starter templates:"]
            + [f"- {t.id}: {t.name} — {t.summary}" for t in self.templates]
        )


class ProfileOutput(ToolOutput):
    account_id: str
    display_name: str
    auth_mode: str
    client_id: str

    def text(self) -> str:
        return f"Signed in as {self.display_name} (account {self.account_id}, {self.auth_mode})."


class ModelConnection(BaseModel):
    id: str
    name: str
    kind: str
    default_model: str | None
    models: list[str]
    #: Where ``models`` came from: the operator's list, the last diagnostics run, the
    #: connection's default, a live provider request, or nothing known.
    models_source: Literal["managed", "last_test", "default_model", "live", "none"]
    #: Result of the last diagnostics run (``None`` when never tested).
    ready: bool | None
    last_tested_at: str | None
    has_key: bool


class ModelsOutput(ToolOutput):
    connections: list[ModelConnection]
    #: True when a provider was contacted for this answer.
    refreshed: bool

    def text(self) -> str:
        if not self.connections:
            return "No model connections. Add one in Studio (Settings → Providers)."
        lines = [f"{len(self.connections)} model connection(s):"]
        for c in self.connections:
            ready = {True: "ready", False: "last test failed", None: "not tested"}[c.ready]
            models = ", ".join(c.models[:10]) or "unknown"
            lines.append(f"- {c.name} [{c.id}] ({c.kind}, {ready}): {models}")
        return _bounded(lines)


class AgentSummary(BaseModel):
    id: str
    name: str
    description: str
    framework: str
    model: str | None
    runnable: bool
    version: int | None
    published: bool
    updated_at: str | None
    studio_url: str


class AgentListOutput(ToolOutput):
    agents: list[AgentSummary]
    next_cursor: str | None

    def text(self) -> str:
        if not self.agents:
            return "No agents."
        lines = [f"{len(self.agents)} agent(s):"]
        lines += [f"- {a.name} [{a.id}] v{a.version} ({a.framework})" for a in self.agents]
        if self.next_cursor:
            lines.append("More available: pass next_cursor.")
        return _bounded(lines)


class AgentOutput(ToolOutput):
    id: str
    name: str
    description: str
    framework: str
    runnable: bool
    published: bool
    version: int
    latest_version: int | None
    spec_hash: str
    #: The approved specification, with credential-looking values redacted.
    spec: dict[str, Any]
    redacted_fields: list[str]
    planner: str | None
    created_at: str | None
    connection: ConnectionRef | None
    #: What must be done in Studio before the agent can run.
    setup_needed: list[str]
    secrets_required: list[str]
    secrets_missing: list[str]
    knowledge_files: int
    tools: list[ToolGrant]
    studio_url: str

    def text(self) -> str:
        lines = [
            f"{self.name} [{self.id}] version {self.version} ({self.framework}), "
            f"hash {self.spec_hash}.",
            f"Runnable: {self.runnable}. Published: {self.published}.",
            _grants_line(self.tools),
        ]
        if self.setup_needed:
            lines.append("Setup needed: " + " ".join(self.setup_needed))
        lines.append(f"Studio: {self.studio_url}")
        return _bounded(lines)


class PlanOutput(ToolOutput):
    draft_id: str
    spec_hash: str
    state: str
    planner: Literal["model", "rules", "template"]
    planner_detail: str
    name: str
    description: str
    model: str | None
    connection_id: str | None
    runnable: bool
    warnings: list[str]
    errors: list[str]
    tools: list[ToolGrant]
    permissions: Permissions
    #: Always true: an agent is created only after a person approves this exact hash.
    approval_required: bool
    review_url: str
    expires_at: str
    #: Measured planner usage reported by the provider; ``None`` when no model was used
    #: or the provider did not report it. Never estimated.
    usage: dict[str, Any] | None

    def text(self) -> str:
        lines = [
            f"Draft {self.draft_id} for '{self.name}' ({self.planner} planner), "
            f"hash {self.spec_hash}. Nothing has been created yet.",
            self.planner_detail,
            _grants_line(self.tools),
            f"Model: {self.model or 'not chosen'}.",
        ]
        if self.errors:
            lines.append("Problems: " + " ".join(self.errors))
        if self.warnings:
            lines.append("Warnings: " + " ".join(self.warnings))
        lines.append(
            f"To create it, the person must review and approve it in Studio: {self.review_url} "
            f"(expires {self.expires_at}). Then call agent_create with the approval reference."
        )
        return _bounded(lines)


class ValidateOutput(ToolOutput):
    draft_id: str
    spec_hash: str
    state: str
    expired: bool
    expires_at: str
    errors: list[str]
    warnings: list[str]
    runnable: bool
    #: True when an approved agent_create could succeed now.
    creatable: bool
    review_url: str

    def text(self) -> str:
        status = "can be created after approval" if self.creatable else "cannot be created"
        lines = [f"Draft {self.draft_id} ({self.state}), hash {self.spec_hash}: {status}."]
        if self.errors:
            lines.append("Problems: " + " ".join(self.errors))
        if self.warnings:
            lines.append("Warnings: " + " ".join(self.warnings))
        return _bounded(lines)


class CreateOutput(ToolOutput):
    agent_id: str
    name: str
    version: int
    spec_hash: str
    draft_id: str
    runnable: bool
    created_at: str | None
    #: True when this answer repeats an earlier success for the same idempotency key.
    replayed: bool
    studio_url: str

    def text(self) -> str:
        again = " (already created earlier with this idempotency key)" if self.replayed else ""
        return (
            f"Created agent '{self.name}' [{self.agent_id}] version {self.version}{again}, "
            f"hash {self.spec_hash}. Open it in Studio: {self.studio_url}"
        )


class ExportOutput(ToolOutput):
    agent_id: str
    version: int
    spec_hash: str
    filename: str
    #: SHA-256 of the archive Studio serves for this version (without documents).
    archive_sha256: str
    size_bytes: int
    file_count: int
    includes_knowledge: bool
    includes_secrets: bool
    #: Studio page to download it; requires signing in to Studio.
    download_url: str

    def text(self) -> str:
        return (
            f"Export of version {self.version} ({self.filename}, {self.size_bytes} bytes, "
            f"{self.file_count} files), archive {self.archive_sha256}, spec {self.spec_hash}. "
            f"No documents or secrets included. Download it in Studio: {self.download_url}"
        )
