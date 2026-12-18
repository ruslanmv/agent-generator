"""The M1 transport policy for ``/mcp``: local deployment, loopback clients only.

Until OAuth (milestone M2) exists, the only principal the gateway can establish
safely is the built-in user of ``AG_AUTH_MODE=local``, and only for requests that
come from this machine. A request is refused when:

* the server is not in ``local`` auth mode (``503 mcp_unavailable``);
* the server is configured behind a proxy (``AG_TRUST_PROXY``), or the request
  carries forwarding headers — a proxied request is not a local one (``403``);
* the TCP peer is not a loopback address (``403 mcp_local_only``);
* the ``Host`` header is not a loopback name — DNS-rebinding protection (``421``);
* an ``Origin`` header is present and is not a loopback origin (``403``).

No MCP SDK import: this module is used even when the SDK is not installed.
"""

from __future__ import annotations

import ipaddress
import json
from dataclasses import dataclass
from urllib.parse import urlsplit

from starlette.types import Receive, Scope, Send

from app.settings import Settings

LOOPBACK_NAMES = frozenset({"localhost", "127.0.0.1", "::1"})
_FORWARDING_HEADERS = (b"forwarded", b"x-forwarded-for", b"x-forwarded-host", b"x-real-ip")


@dataclass(frozen=True)
class Refusal:
    status: int
    code: str
    message: str
    headers: tuple[tuple[str, str], ...] = ()


def _is_loopback_ip(host: str) -> bool:
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _hostname(value: str) -> str | None:
    """Hostname of a Host header (``name[:port]`` or ``[v6]:port``), lower-cased."""
    try:
        parts = urlsplit(f"//{value}")
        _ = parts.port  # raises ValueError on a malformed port
    except ValueError:
        return None
    return (parts.hostname or "").lower() or None


def _loopback_origin(origin: str) -> bool:
    try:
        parts = urlsplit(origin)
        _ = parts.port
    except ValueError:
        return False
    if parts.scheme not in ("http", "https") or parts.path not in ("", "/"):
        return False
    if parts.username or parts.password or parts.query or parts.fragment:
        return False
    host = (parts.hostname or "").lower()
    return host in LOOPBACK_NAMES or _is_loopback_ip(host)


def eligibility(settings: Settings) -> Refusal | None:
    """Why this deployment may not serve MCP at all (``None`` when it may)."""
    if settings.auth_mode != "local":
        return Refusal(
            503,
            "mcp_unavailable",
            "MCP is available only on a local single-user server (AG_AUTH_MODE=local) until "
            "OAuth sign-in for MCP clients is implemented.",
        )
    if settings.trust_proxy:
        return Refusal(
            503,
            "mcp_unavailable",
            "MCP is not served behind a proxy (AG_TRUST_PROXY) in this release.",
        )
    return None


def check_request(scope: Scope, settings: Settings) -> Refusal | None:
    """Why this request may not reach the MCP tools (``None`` when it may)."""
    refusal = eligibility(settings)
    if refusal is not None:
        return refusal
    headers = {k.lower(): v for k, v in scope.get("headers") or []}
    if any(name in headers for name in _FORWARDING_HEADERS):
        return Refusal(403, "mcp_local_only", "MCP accepts only direct requests from this machine.")
    client = scope.get("client")
    if not client or not _is_loopback_ip(str(client[0])):
        return Refusal(403, "mcp_local_only", "MCP accepts requests only from this machine.")
    host = _hostname(headers.get(b"host", b"").decode("latin-1"))
    if host is None or not (host in LOOPBACK_NAMES or _is_loopback_ip(host)):
        return Refusal(421, "host_not_allowed", "MCP answers only to localhost addresses.")
    origin = headers.get(b"origin")
    if origin is not None and not _loopback_origin(origin.decode("latin-1")):
        return Refusal(403, "origin_not_allowed", "MCP does not accept requests from web sites.")
    return None


async def send_refusal(refusal: Refusal, scope: Scope, send: Send) -> None:
    state = scope.get("state") or {}
    body = json.dumps(
        {
            "error": {
                "code": refusal.code,
                "message": refusal.message,
                "request_id": state.get("request_id"),
            }
        }
    ).encode("utf-8")
    await send(
        {
            "type": "http.response.start",
            "status": refusal.status,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode("ascii")),
                (b"cache-control", b"no-store"),
                *((k.lower().encode("latin-1"), v.encode("latin-1")) for k, v in refusal.headers),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})


class Unavailable:
    """ASGI app answering every request with a fixed refusal (MCP switched on but not
    allowed here, or the SDK is missing)."""

    def __init__(self, refusal: Refusal) -> None:
        self.refusal = refusal

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":  # pragma: no cover - websockets are not routed here
            return
        await send_refusal(self.refusal, scope, send)
