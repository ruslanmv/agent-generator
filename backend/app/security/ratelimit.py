"""In-process sliding-window rate limiter.

Protects sign-in, planning and run creation from abuse. State is per process: with
several API replicas each one enforces its own window (documented in SECURITY.md).
"""

from __future__ import annotations

import threading
import time
from collections import defaultdict, deque

from fastapi import Request

from app.errors import ApiError
from app.settings import get_settings


class RateLimiter:
    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def check(self, key: str, limit: int, window: float = 60.0) -> None:
        now = time.monotonic()
        with self._lock:
            hits = self._hits[key]
            while hits and now - hits[0] > window:
                hits.popleft()
            if len(hits) >= limit:
                retry_after = max(1, int(window - (now - hits[0])) + 1)
                raise ApiError(
                    429,
                    "rate_limited",
                    f"Too many requests. Try again in {retry_after} seconds.",
                    headers={"Retry-After": str(retry_after)},
                )
            hits.append(now)
            if len(self._hits) > 50_000:  # bound memory under key churn
                for stale in [k for k, v in self._hits.items() if not v or now - v[-1] > window]:
                    del self._hits[stale]

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


limiter = RateLimiter()


def client_ip(request: Request) -> str:
    """Peer address; ``X-Forwarded-For`` is honoured only behind a trusted proxy.

    Each proxy appends the address it received the request from, so only the last
    ``trust_proxy_hops`` entries were written by trusted proxies. Anything further left
    came from the client and could be invented to dodge rate limits or the audit log.
    """
    settings = get_settings()
    if settings.trust_proxy:
        forwarded = request.headers.get("x-forwarded-for", "")
        entries = [entry.strip() for entry in forwarded.split(",") if entry.strip()]
        if entries:
            return entries[max(0, len(entries) - settings.trust_proxy_hops)][:64]
    return request.client.host if request.client else "unknown"
