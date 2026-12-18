"""Attach (or refuse) the MCP endpoint at ``/mcp`` when ``AG_MCP_ENABLED=true``.

* Flag off → nothing is mounted and the MCP SDK is never imported (``/mcp`` is 404).
* Flag on, deployment not eligible (not ``local`` auth mode, or behind a proxy) →
  ``/mcp`` answers ``503 mcp_unavailable`` and an error is logged at startup. The rest
  of the platform keeps working. The SDK is not imported.
* Flag on, SDK not installed → ``503`` and an error naming the missing extra.
* Otherwise → the Streamable HTTP gateway behind the loopback guard. Its session
  manager is started by the application lifespan (``app.state.mcp_gateway``).
"""

from __future__ import annotations

import structlog
from fastapi import FastAPI
from starlette.routing import Route
from starlette.types import ASGIApp

from app.mcp.guard import Refusal, Unavailable, eligibility
from app.settings import Settings

PATH = "/mcp"


def install(app: FastAPI, settings: Settings) -> None:
    log = structlog.get_logger("mcp")
    refusal = eligibility(settings)
    if refusal is not None:
        log.error(
            "mcp.refused",
            reason=refusal.message,
            auth_mode=settings.auth_mode,
            trust_proxy=settings.trust_proxy,
        )
        _attach(app, Unavailable(refusal))
        return
    try:
        from app.mcp.transport import McpGateway
    except ImportError as exc:
        log.error(
            "mcp.sdk_missing",
            error=str(exc),
            hint="Install the optional extra: pip install 'agent-generator-backend[mcp]'",
        )
        missing = Refusal(503, "mcp_unavailable", "The MCP SDK is not installed on this server.")
        _attach(app, Unavailable(missing))
        return
    gateway = McpGateway(settings)
    app.state.mcp_gateway = gateway
    _attach(app, gateway)
    log.info("mcp.enabled", path=PATH, policy="local-loopback-only", stateless=True)


def _attach(app: FastAPI, asgi: ASGIApp) -> None:
    # A Route whose endpoint is neither a function nor a method serves it as an ASGI app
    # for every method; ``add_route`` does the same but is typed for request handlers.
    app.router.routes.append(Route(PATH, endpoint=asgi, include_in_schema=False))
