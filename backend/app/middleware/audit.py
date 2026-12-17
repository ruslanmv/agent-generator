"""Request id, access log, audit trail and request counters.

For every request:

- Assigns a request id (or accepts a well-formed ``X-Request-Id``) and echoes it, so
  logs from the web app, the API and a run can be correlated.
- Logs one structured access line.
- Persists an :class:`AuditEvent` for mutating ``/api/*`` calls (never the body).
"""

from __future__ import annotations

import re
import time
from collections import Counter
from collections.abc import Awaitable, Callable
from uuid import uuid4

import structlog
from fastapi import Request, Response
from starlette.middleware.base import BaseHTTPMiddleware

from app.db.models.audit import AuditEvent
from app.db.session import get_sessionmaker
from app.security.ratelimit import client_ip

REQUEST_ID_HEADER = "X-Request-Id"
_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{8,64}$")
_MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}

log = structlog.get_logger("http")

#: ``(method, status class)`` → count, exposed at ``/metrics``.
REQUEST_COUNTS: Counter[tuple[str, str]] = Counter()


class AuditMiddleware(BaseHTTPMiddleware):
    async def dispatch(
        self, request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        supplied = request.headers.get(REQUEST_ID_HEADER, "")
        request_id = supplied if _REQUEST_ID_RE.match(supplied) else str(uuid4())
        request.state.request_id = request_id
        structlog.contextvars.bind_contextvars(request_id=request_id)

        start = time.monotonic()
        try:
            response = await call_next(request)
        finally:
            structlog.contextvars.unbind_contextvars("request_id")
        duration_ms = round((time.monotonic() - start) * 1000, 2)
        response.headers[REQUEST_ID_HEADER] = request_id
        REQUEST_COUNTS[(request.method, f"{response.status_code // 100}xx")] += 1

        path = request.url.path
        if path not in ("/livez", "/readyz", "/healthz", "/metrics"):
            log.info(
                "http.request",
                request_id=request_id,
                method=request.method,
                path=path,
                status_code=response.status_code,
                duration_ms=duration_ms,
                user_id=getattr(request.state, "user_id", None),
            )
        if request.method in _MUTATING_METHODS and path.startswith("/api/"):
            await self._audit(request, response, request_id)
        return response

    @staticmethod
    async def _audit(request: Request, response: Response, request_id: str) -> None:
        try:
            async with get_sessionmaker()() as session:
                session.add(
                    AuditEvent(
                        actor_id=getattr(request.state, "user_id", None),
                        actor_username=getattr(request.state, "username", None),
                        method=request.method,
                        path=request.url.path[:512],
                        status_code=response.status_code,
                        request_id=request_id,
                        ip=client_ip(request),
                        user_agent=(request.headers.get("user-agent") or "")[:512] or None,
                    )
                )
                await session.commit()
        except Exception:  # pragma: no cover - audit must not break requests
            log.exception("audit.write_failed", path=request.url.path)
