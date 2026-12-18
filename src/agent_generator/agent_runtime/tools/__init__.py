"""The tool catalogue and the guard that stands between the model and every tool.

``TOOL_CATALOG`` is the complete, reviewed list of things a generated agent can do. A
specification grants tools to agents by id; nothing outside this catalogue is reachable.

:class:`ToolBox` enforces — in code, independent of anything the model says:

* the tool is declared in the specification *and* assigned to the calling agent;
* network tools need ``permissions.network``;
* tools that change the outside world need ``permissions.external_write``;
* sensitive tools wait for a human decision;
* a run-wide tool-call budget;
* in a *dry run*, tools that change the outside world are refused before anything is sent
  (and before any approval is requested).
"""

from __future__ import annotations

import threading
from typing import Any, Callable, Mapping

from .base import (
    DryRunBlocked,
    PermissionDenied,
    ToolContext,
    ToolDefinition,
    ToolError,
    ToolResult,
    validate_arguments,
)
from .calculator import CALCULATOR
from .knowledge_tools import KNOWLEDGE_SEARCH, LIST_DOCUMENTS, READ_DOCUMENT
from .tables import DESCRIBE_TABLE, QUERY_TABLE
from .web import WEB_FETCH, WEB_SEARCH
from .webhook import SEND_WEBHOOK, webhook_env_name

TOOL_CATALOG: dict[str, ToolDefinition] = {
    tool.name: tool
    for tool in (
        KNOWLEDGE_SEARCH,
        LIST_DOCUMENTS,
        READ_DOCUMENT,
        DESCRIBE_TABLE,
        QUERY_TABLE,
        CALCULATOR,
        WEB_SEARCH,
        WEB_FETCH,
        SEND_WEBHOOK,
    )
}

#: ``approve(request) -> (approved, reason)``. ``request`` has tool, arguments, task_id.
ApprovalHandler = Callable[[dict[str, Any]], tuple[bool, str]]


def describe_catalog() -> list[dict[str, Any]]:
    """Catalogue as plain data, for user interfaces and docs."""
    return [tool.describe() for tool in TOOL_CATALOG.values()]


def required_credentials(spec: Mapping[str, Any]) -> list[str]:
    """Environment variable names the specification's tools need (names only)."""
    names: list[str] = []
    for entry in spec.get("tools") or []:
        definition = TOOL_CATALOG.get(str(entry.get("template")))
        if definition is None:
            continue
        if definition.name == SEND_WEBHOOK.name:
            try:
                candidates: tuple[str, ...] = (webhook_env_name(entry.get("inputs") or {}),)
            except ToolError:
                candidates = definition.credentials
        else:
            candidates = definition.credentials
        for name in candidates:
            if name not in names:
                names.append(name)
    return names


def check_spec_tools(spec: Mapping[str, Any]) -> tuple[list[str], list[str]]:
    """Validate a specification's tools against the catalogue.

    Returns ``(errors, warnings)``. Errors make the specification non-runnable.
    """
    errors: list[str] = []
    warnings: list[str] = []
    permissions = spec.get("permissions") or {}
    knowledge_enabled = bool((spec.get("knowledge") or {}).get("enabled"))
    declared: dict[str, ToolDefinition] = {}
    for entry in spec.get("tools") or []:
        tool_id, template = str(entry.get("id")), str(entry.get("template"))
        definition = TOOL_CATALOG.get(template)
        if definition is None:
            errors.append(
                f"Tool '{tool_id}' uses unknown template '{template}'. "
                f"Available: {', '.join(sorted(TOOL_CATALOG))}."
            )
            continue
        declared[tool_id] = definition
        if definition.network and not permissions.get("network"):
            errors.append(
                f"Tool '{tool_id}' reaches the network, but network access is not granted "
                "(permissions.network)."
            )
        if definition.writes and not permissions.get("external_write"):
            errors.append(
                f"Tool '{tool_id}' changes external systems, but that is not granted "
                "(permissions.external_write)."
            )
        if definition.needs_knowledge and not knowledge_enabled:
            errors.append(
                f"Tool '{tool_id}' needs the knowledge base, but it is disabled (knowledge.enabled)."
            )
        if definition.name == SEND_WEBHOOK.name:
            try:
                webhook_env_name(entry.get("inputs") or {})
            except ToolError as exc:
                errors.append(f"Tool '{tool_id}': {exc}")
    used = {tool for agent in spec.get("agents") or [] for tool in agent.get("tools") or []}
    for tool_id in declared:
        if tool_id not in used:
            warnings.append(f"Tool '{tool_id}' is declared but no agent uses it.")
    return errors, warnings


class ToolBox:
    """Executes tool calls for one run, enforcing permissions, approvals and budget."""

    def __init__(
        self,
        spec: Mapping[str, Any],
        *,
        env: Mapping[str, str],
        knowledge: Any = None,
        files_dir: Any = None,
        approvals: ApprovalHandler | None = None,
        cite: Callable[[dict[str, Any]], int] | None = None,
        dry_run: bool = False,
    ) -> None:
        self._spec = spec
        self._env = env
        self._knowledge = knowledge
        self._files_dir = files_dir
        self._approvals = approvals
        self._cite = cite
        #: Refuse every tool whose catalogue entry has ``writes=True``.
        self.dry_run = bool(dry_run)
        self._permissions: Mapping[str, Any] = spec.get("permissions") or {}
        self._budget = int((spec.get("limits") or {}).get("max_tool_calls", 16))
        self._used = 0
        self._lock = threading.Lock()
        self._by_id: dict[str, tuple[ToolDefinition, Mapping[str, str]]] = {}
        for entry in spec.get("tools") or []:
            definition = TOOL_CATALOG.get(str(entry.get("template")))
            if definition is not None:
                self._by_id[str(entry.get("id"))] = (definition, entry.get("inputs") or {})
        self._agent_tools = {
            str(agent.get("id")): [t for t in agent.get("tools") or [] if t in self._by_id]
            for agent in spec.get("agents") or []
        }

    @property
    def calls_used(self) -> int:
        return self._used

    def schemas_for(self, agent_id: str) -> list[dict[str, Any]]:
        """OpenAI ``tools`` entries for one agent, named by the spec's tool ids."""
        schemas = []
        for tool_id in self._agent_tools.get(agent_id, []):
            definition, _ = self._by_id[tool_id]
            schema = definition.schema()
            schema["function"]["name"] = tool_id
            schemas.append(schema)
        return schemas

    def needs_approval(self, tool_id: str) -> bool:
        definition, _ = self._by_id[tool_id]
        return definition.requires_approval or tool_id in (
            self._permissions.get("require_approval") or []
        )

    def authorize(self, agent_id: str, tool_id: str) -> ToolDefinition:
        """Raise :class:`PermissionDenied` unless this agent may call this tool."""
        if tool_id not in self._by_id:
            raise PermissionDenied(f"'{tool_id}' is not a tool of this agent.")
        if tool_id not in self._agent_tools.get(agent_id, []):
            raise PermissionDenied(f"Agent '{agent_id}' is not allowed to use '{tool_id}'.")
        definition, _ = self._by_id[tool_id]
        if definition.network and not self._permissions.get("network"):
            raise PermissionDenied(f"'{tool_id}' needs network access, which is not granted.")
        if definition.writes and not self._permissions.get("external_write"):
            raise PermissionDenied(
                f"'{tool_id}' changes external systems, which is not granted."
            )
        return definition

    def execute(
        self,
        agent_id: str,
        tool_id: str,
        arguments: Any,
        *,
        task_id: str = "",
        on_approval_request: Callable[[dict[str, Any]], None] | None = None,
    ) -> ToolResult:
        """Run one tool call. Raises :class:`PermissionDenied` or :class:`ToolError`."""
        definition = self.authorize(agent_id, tool_id)
        cleaned = validate_arguments(definition.parameters, arguments)
        if self.dry_run and definition.writes:
            # Decided from the reviewed catalogue, never from model output. Checked before
            # the approval step, so a dry run never asks a person to approve anything.
            raise DryRunBlocked(
                f"'{tool_id}' changes external systems, so it was not run and nothing was "
                "sent. Describe what you would have done instead."
            )
        with self._lock:
            if self._used >= self._budget:
                raise PermissionDenied(
                    f"The tool-call budget for this run ({self._budget}) is used up."
                )
            self._used += 1
        if self.needs_approval(tool_id):
            request = {"tool": tool_id, "arguments": cleaned, "task_id": task_id}
            if self._approvals is None:
                raise PermissionDenied(
                    f"'{tool_id}' needs human approval, and nobody is available to approve it "
                    "in this run."
                )
            if on_approval_request is not None:
                on_approval_request(request)
            approved, reason = self._approvals(request)
            if not approved:
                raise PermissionDenied(
                    f"A person declined '{tool_id}'" + (f": {reason}" if reason else ".")
                )
        _, inputs = self._by_id[tool_id]
        context = ToolContext(
            spec=self._spec,
            inputs=inputs,
            env=self._env,
            knowledge=self._knowledge,
            files_dir=self._files_dir,
            cite=self._cite,
        )
        return definition.handler(cleaned, context)


__all__ = [
    "ApprovalHandler",
    "DryRunBlocked",
    "PermissionDenied",
    "TOOL_CATALOG",
    "ToolBox",
    "ToolContext",
    "ToolDefinition",
    "ToolError",
    "ToolResult",
    "check_spec_tools",
    "describe_catalog",
    "required_credentials",
    "validate_arguments",
]
