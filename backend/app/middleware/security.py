"""Browser-facing protections: host check, cross-site request check, response headers."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from urllib.parse import urlsplit

from fastapi import Request, Response
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from app.settings import get_settings

_UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
_LOCAL_HOSTS = {"localhost", "127.0.0.1", "[::1]", "::1", "testserver"}


def _origin_of(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}" if parts.scheme and parts.netloc else ""


def _reject(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(
        {"error": {"code": code, "message": message, "request_id": None}}, status_code=status
    )


class SecurityMiddleware(BaseHTTPMiddleware):
    async def dispatch(
        self, request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        settings = get_settings()
        host_header = request.headers.get("host", "")
        hostname = urlsplit(f"//{host_header}").hostname or ""

        # Local mode has no sign-in, so the API must only answer to names that mean
        # "this machine" — otherwise a hostile web page could reach it by DNS rebinding.
        if settings.auth_mode == "local":
            allowed_hosts = _LOCAL_HOSTS | {urlsplit(settings.public_url).hostname or ""}
            if hostname not in allowed_hosts:
                return _reject(
                    400, "host_not_allowed", "This server only answers to its local address."
                )

        # Cross-site request forgery: a browser sends Origin on cross-origin writes.
        # Requests that carry an explicit Authorization header are not cookie-driven.
        if (
            request.method in _UNSAFE_METHODS
            and request.url.path.startswith("/api/")
            and "authorization" not in request.headers
        ):
            origin = request.headers.get("origin")
            if origin:
                allowed = {o.rstrip("/") for o in settings.cors_origins}
                allowed.add(_origin_of(settings.public_url))
                allowed.add(f"{request.url.scheme}://{host_header}")
                if origin.rstrip("/") not in allowed:
                    return _reject(
                        403,
                        "origin_not_allowed",
                        "This request came from a site that is not allowed.",
                    )

        response = await call_next(request)
        headers = response.headers
        headers.setdefault("X-Content-Type-Options", "nosniff")
        headers.setdefault("X-Frame-Options", "DENY")
        headers.setdefault("Referrer-Policy", "no-referrer")
        headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        if request.url.path.startswith("/api/"):
            headers.setdefault("Cache-Control", "no-store")
            headers.setdefault(
                "Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'"
            )
        if settings.env == "prod":
            headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        return response
