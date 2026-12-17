"""Agent runtime — the code that actually runs a generated agent.

This package has two homes and behaves identically in both:

* inside the engine as ``agent_generator.agent_runtime`` (unit-tested here), and
* vendored verbatim into every generated project as ``<package>.runtime``, so an exported
  agent owns its runtime and keeps working without ``agent-generator`` installed.

Constraints that follow from being vendored:

* relative imports only;
* standard library plus ``langgraph`` (and optionally ``pypdf`` for PDF ingestion);
* the agent specification is consumed as plain JSON (no pydantic).

Nothing in this package evaluates model output as code. Tools are a fixed, reviewed
catalogue; the model can only choose among the tools the specification grants.
"""

from __future__ import annotations

#: Version of the runtime contract (event protocol, job protocol, tool catalogue).
RUNTIME_VERSION = "1.0.0"

__all__ = ["RUNTIME_VERSION"]
