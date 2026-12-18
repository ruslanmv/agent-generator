"""Streamable HTTP transport for ``/mcp`` (official MCP Python SDK).

Decisions (ADR-001):

* **Stateless** Streamable HTTP with **JSON responses**: every POST is served on its
  own; there is no ``Mcp-Session-Id`` and nothing to hijack. Identity is established
  per request by the guard below, never by a session id. Server-to-client requests
  (sampling, elicitation) are therefore unavailable — no tool needs them.
* Mounted in the FastAPI application at ``/mcp`` (not a separate service), so REST
  and MCP share one process, one database engine and one set of services. The SDK's
  session manager is started by the application lifespan.
* Before the SDK sees a request: the loopback guard (:mod:`app.mcp.guard`), the local
  principal, and a per-principal rate limit. The SDK then applies its own Host/Origin
  validation (defence in depth) and the request body limit.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from mcp.server import ServerRequestContext
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager
from mcp.server.transport_security import TransportSecuritySettings
from starlette.types import Receive, Scope, Send

from app.db.session import get_sessionmaker
from app.errors import ApiError
from app.mcp.guard import Refusal, check_request, send_refusal
from app.mcp.principal import Principal, local_principal
from app.mcp.server import build_server
from app.security.deps import get_local_user
from app.security.ratelimit import limiter
from app.settings import Settings, get_settings

SCOPE_KEY = "mcp_principal"

_LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]", "localhost:*", "127.0.0.1:*", "[::1]:*"]
_LOOPBACK_ORIGINS = [
    f"{scheme}://{host}{port}"
    for scheme in ("http", "https")
    for host in ("localhost", "127.0.0.1", "[::1]")
    for port in ("", ":*")
]


def principal_from_scope(ctx: ServerRequestContext[Any, Any]) -> Principal | None:
    """The principal the gateway stored for this HTTP request (``None`` if absent)."""
    scope = getattr(ctx.request, "scope", None)
    if not isinstance(scope, dict):
        return None
    value = (scope.get("state") or {}).get(SCOPE_KEY)
    return value if isinstance(value, Principal) else None


class McpGateway:
    """ASGI app for ``/mcp``: guard → principal → rate limit → SDK transport."""

    def __init__(self, settings: Settings) -> None:
        self.server = build_server(principal_from_scope)
        self.manager = StreamableHTTPSessionManager(
            app=self.server,
            json_response=True,
            stateless=True,
            security_settings=TransportSecuritySettings(
                enable_dns_rebinding_protection=True,
                allowed_hosts=_LOOPBACK_HOSTS,
                allowed_origins=_LOOPBACK_ORIGINS,
            ),
            max_request_body_size=settings.mcp_max_body_bytes,
        )
        self._running = False

    @asynccontextmanager
    async def run(self) -> AsyncIterator[None]:
        """Run the SDK session manager. Enter once, from the application lifespan."""
        async with self.manager.run():
            self._running = True
            try:
                yield
            finally:
                self._running = False

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":  # pragma: no cover - only HTTP is routed here
            return
        settings = get_settings()
        refusal = check_request(scope, settings)
        if refusal is not None:
            await send_refusal(refusal, scope, send)
            return
        if not self._running:
            await send_refusal(
                Refusal(503, "mcp_unavailable", "The MCP gateway is not running."), scope, send
            )
            return
        principal = await self._local_principal()
        try:
            limiter.check(f"mcp:{principal.user_id}", settings.mcp_rate_limit_per_minute)
        except ApiError as exc:
            headers = tuple((exc.headers or {}).items())
            await send_refusal(
                Refusal(exc.status_code, exc.code, exc.message, headers), scope, send
            )
            return
        scope.setdefault("state", {})[SCOPE_KEY] = principal
        await self.manager.handle_request(scope, receive, send)

    @staticmethod
    async def _local_principal() -> Principal:
        async with get_sessionmaker()() as session:
            user = await get_local_user(session)
            await session.commit()
            return local_principal(user.id)
