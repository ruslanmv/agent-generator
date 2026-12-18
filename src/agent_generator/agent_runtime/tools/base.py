"""Tool contract: what a tool declares and how the runtime guards it."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Mapping


class ToolError(Exception):
    """The tool ran and failed. The message is returned to the model and shown in the trace."""


class PermissionDenied(Exception):
    """The specification does not allow this tool call. Never retried."""


class DryRunBlocked(PermissionDenied):
    """A dry run refused a tool that changes external systems. Nothing was sent."""


@dataclass
class ToolContext:
    """Everything a tool may touch. Tools get nothing else."""

    #: Parsed agent specification (plain JSON).
    spec: Mapping[str, Any]
    #: Per-tool settings from ``ToolSpec.inputs``.
    inputs: Mapping[str, str]
    #: Environment visible to tools (already scrubbed by the caller).
    env: Mapping[str, str]
    #: Retrieval index over the agent's documents, or ``None``.
    knowledge: Any = None
    #: Directory holding the agent's tabular files (read-only), or ``None``.
    files_dir: Path | None = None
    #: Allocates run-wide citation numbers: ``cite(source_dict) -> int``.
    cite: Callable[[dict[str, Any]], int] | None = None


@dataclass
class ToolResult:
    #: Text handed back to the model.
    content: str
    #: Sources this result is based on (documents, URLs).
    sources: list[dict[str, Any]] = field(default_factory=list)


@dataclass(frozen=True)
class ToolDefinition:
    """A reviewed tool the specification can grant to an agent."""

    name: str
    title: str
    description: str
    #: JSON Schema (object) describing the arguments.
    parameters: dict[str, Any]
    #: Plain-language description of what comes back.
    returns: str
    handler: Callable[[dict[str, Any], ToolContext], ToolResult]
    #: Reaches the network. Requires ``permissions.network``.
    network: bool = False
    #: Changes something outside the agent. Requires ``permissions.external_write``.
    writes: bool = False
    #: Always waits for a human decision; a specification cannot switch this off.
    requires_approval: bool = False
    #: Needs the agent's knowledge base to be enabled.
    needs_knowledge: bool = False
    #: Environment variables the tool needs (names only — never values).
    credentials: tuple[str, ...] = ()
    #: Hard limits the tool enforces on itself.
    restrictions: str = ""

    def schema(self) -> dict[str, Any]:
        """OpenAI ``tools`` entry."""
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            },
        }

    def describe(self) -> dict[str, Any]:
        """Catalogue entry for user interfaces and documentation."""
        return {
            "id": self.name,
            "title": self.title,
            "description": self.description,
            "input_schema": self.parameters,
            "output": self.returns,
            "permissions": {
                "network": self.network,
                "external_write": self.writes,
                "access": "write" if self.writes else "read",
            },
            "requires_approval": self.requires_approval,
            "needs_knowledge": self.needs_knowledge,
            "credentials": list(self.credentials),
            "restrictions": self.restrictions,
        }


_JSON_TYPES: dict[str, tuple[type, ...]] = {
    "string": (str,),
    "integer": (int,),
    "number": (int, float),
    "boolean": (bool,),
    "object": (dict,),
    "array": (list,),
}


def validate_arguments(schema: Mapping[str, Any], arguments: Any) -> dict[str, Any]:
    """Validate model-supplied arguments against a (small subset of) JSON Schema.

    Raises :class:`ToolError` with a message the model can act on.
    """
    if not isinstance(arguments, dict):
        raise ToolError("Arguments must be a JSON object.")
    properties: Mapping[str, Any] = schema.get("properties", {})
    for name in schema.get("required", []):
        if name not in arguments or arguments[name] in (None, ""):
            raise ToolError(f"Missing required argument '{name}'.")
    cleaned: dict[str, Any] = {}
    for name, value in arguments.items():
        if name not in properties:
            if schema.get("additionalProperties") is False:
                raise ToolError(
                    f"Unknown argument '{name}'. Allowed: {', '.join(sorted(properties)) or 'none'}."
                )
            continue
        if value is None:
            continue
        cleaned[name] = _coerce(name, value, properties[name])
    return cleaned


def _coerce(name: str, value: Any, prop: Mapping[str, Any]) -> Any:
    expected = prop.get("type")
    if expected in ("integer", "number") and isinstance(value, str):
        try:
            value = int(value) if expected == "integer" else float(value)
        except ValueError as exc:
            raise ToolError(f"Argument '{name}' must be a {expected}.") from exc
    if expected == "integer" and isinstance(value, float) and value.is_integer():
        value = int(value)
    if expected == "boolean" and isinstance(value, str) and value.lower() in ("true", "false"):
        value = value.lower() == "true"
    if expected in _JSON_TYPES:
        allowed = _JSON_TYPES[expected]
        if isinstance(value, bool) and expected in ("integer", "number"):
            raise ToolError(f"Argument '{name}' must be a {expected}.")
        if not isinstance(value, allowed):
            raise ToolError(f"Argument '{name}' must be a {expected}.")
    if "enum" in prop and value not in prop["enum"]:
        raise ToolError(f"Argument '{name}' must be one of: {', '.join(map(str, prop['enum']))}.")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in prop and value < prop["minimum"]:
            raise ToolError(f"Argument '{name}' must be at least {prop['minimum']}.")
        if "maximum" in prop and value > prop["maximum"]:
            raise ToolError(f"Argument '{name}' must be at most {prop['maximum']}.")
    if isinstance(value, str) and "maxLength" in prop and len(value) > prop["maxLength"]:
        raise ToolError(f"Argument '{name}' is too long (max {prop['maxLength']} characters).")
    return value


__all__ = [
    "DryRunBlocked",
    "PermissionDenied",
    "ToolContext",
    "ToolDefinition",
    "ToolError",
    "ToolResult",
    "validate_arguments",
]
