"""The MCP server: tool listing and dispatch on the official Python SDK (low-level API).

The low-level ``Server`` is used so the tool contract is ours, explicitly: each tool
lists the JSON Schema of its Pydantic input and output models and annotations that
match its behaviour; every result carries ``structuredContent`` plus a bounded text
fallback. Input validation failures and service errors are tool results with
``isError: true`` (the model can correct itself); an unknown tool name is a protocol
error (``-32602``).

The principal is resolved by a callable supplied by the transport. Over HTTP it reads
what the loopback guard stored in the ASGI scope; the SDK's in-process test client
supplies a fixed principal. Tool arguments never decide who the caller is.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any
from uuid import uuid4

import mcp_types as types
from mcp.server import Server, ServerRequestContext
from mcp.shared.exceptions import MCPError
from mcp_types.jsonrpc import INVALID_PARAMS

from app import __version__
from app.mcp import tools
from app.mcp.errors import ToolFailure
from app.mcp.principal import Principal

SERVER_NAME = "agent-generator"
INSTRUCTIONS = (
    "Agent Generator creates AI agents from a plain-language goal. Flow: agent_plan saves a "
    "draft and returns review_url; the person opens it in Studio and approves the exact "
    "spec_hash; then agent_create with the approval reference and an idempotency_key. "
    "Credentials, documents and approvals are managed in Studio, never through this connection."
)

PrincipalResolver = Callable[[ServerRequestContext[Any, Any]], Principal | None]


def _schema(model: type[Any]) -> dict[str, Any]:
    schema: dict[str, Any] = model.model_json_schema()
    schema.setdefault("type", "object")
    return schema


def tool_listing() -> list[types.Tool]:
    return [
        types.Tool(
            name=tool.name,
            title=tool.title,
            description=tool.description,
            input_schema=_schema(tool.input_model),
            output_schema=_schema(tool.output_model),
            annotations=types.ToolAnnotations(
                title=tool.title,
                read_only_hint=tool.read_only,
                destructive_hint=tool.destructive,
                idempotent_hint=tool.idempotent,
                open_world_hint=tool.open_world,
            ),
        )
        for tool in tools.REGISTRY.values()
    ]


def _request_id(ctx: ServerRequestContext[Any, Any]) -> str:
    request = ctx.request
    state = getattr(request, "state", None)
    value = getattr(state, "request_id", None) if state is not None else None
    return str(value) if value else str(uuid4())


def build_server(resolve_principal: PrincipalResolver) -> Server[Any]:
    listing = tool_listing()

    async def list_tools(
        _ctx: ServerRequestContext[Any, Any], _params: types.PaginatedRequestParams | None
    ) -> types.ListToolsResult:
        return types.ListToolsResult(tools=listing)

    async def call_tool(
        ctx: ServerRequestContext[Any, Any], params: types.CallToolRequestParams
    ) -> types.CallToolResult:
        request_id = _request_id(ctx)
        principal = resolve_principal(ctx)
        if principal is None:
            failure = ToolFailure("authentication_required", "Not signed in.", status=401)
            return types.CallToolResult(
                content=[types.TextContent(text=failure.text(request_id))],
                structured_content=failure.payload(request_id),
                is_error=True,
            )
        try:
            outcome = await tools.invoke(params.name, params.arguments, principal, request_id)
        except tools.UnknownTool as exc:
            raise MCPError(INVALID_PARAMS, f"Unknown tool: {params.name}") from exc
        return types.CallToolResult(
            content=[types.TextContent(text=outcome.text)],
            structured_content=outcome.structured,
            is_error=not outcome.ok,
        )

    return Server(
        SERVER_NAME,
        version=__version__,
        title="Agent Generator",
        instructions=INSTRUCTIONS,
        on_list_tools=list_tools,
        on_call_tool=call_tool,
    )
