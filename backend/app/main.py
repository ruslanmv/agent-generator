"""FastAPI application factory.

``create_app`` wires settings, logging, middleware and routers. ASGI servers import
``app.main:app``.
"""

from __future__ import annotations

import gzip
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack, asynccontextmanager
from pathlib import Path

import structlog
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from starlette.concurrency import run_in_threadpool

from app import __version__
from app.api import (
    account,
    admin,
    agent_resources,
    agents,
    auth,
    compatibility,
    drafts,
    health,
    marketplace,
    ollabridge,
    platform,
    providers,
    published,
    runs,
    studio,
    test_cases,
)
from app.db.migrate import upgrade_async
from app.db.session import dispose_engine
from app.errors import ApiError, install_error_handlers
from app.logging import configure_logging
from app.mcp import mount as mcp_mount
from app.middleware.audit import AuditMiddleware
from app.middleware.security import SecurityMiddleware
from app.services import execution
from app.settings import Settings, get_settings
from app.telemetry import setup_telemetry


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    configure_logging(level=settings.log_level, json=settings.env == "prod")
    log = structlog.get_logger("app")

    problems = settings.production_problems()
    if settings.env == "prod" and problems:
        for problem in problems:
            log.error("config.insecure", problem=problem)
        raise RuntimeError("Refusing to start in production: " + " ".join(problems))
    if settings.env == "staging":
        for problem in problems:
            log.warning("config.insecure", problem=problem)

    if settings.auto_migrate:
        await upgrade_async()

    supervisor: execution.Supervisor | None = None
    if settings.worker_mode == "embedded":
        supervisor = execution.Supervisor()
        execution.set_supervisor(supervisor)
        await supervisor.start()

    log.info(
        "service.start",
        service=settings.service_name,
        version=__version__,
        env=settings.env,
        auth_mode=settings.auth_mode,
        worker_mode=settings.worker_mode,
        mcp_enabled=settings.mcp_enabled,
    )
    try:
        async with AsyncExitStack() as stack:
            # The MCP SDK's session manager lives exactly as long as the application.
            gateway = getattr(app.state, "mcp_gateway", None)
            if gateway is not None:
                await stack.enter_async_context(gateway.run())
            yield
    finally:
        if supervisor is not None:
            await supervisor.stop()
            execution.set_supervisor(None)
        await dispose_engine()
        log.info("service.stop", service=settings.service_name)


# Text files of the web app go gzip-compressed to browsers that accept it (roughly a third of
# the size), which matters most on phones and slow connections. Only these public, identical-
# for-everyone files are compressed; API responses are not.
_COMPRESSIBLE = {
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json",
    ".map": "application/json",
    ".webmanifest": "application/manifest+json",
    ".txt": "text/plain; charset=utf-8",
}
_COMPRESS_MIN_BYTES = 1024


def _accepts_gzip(accept_encoding: str) -> bool:
    """Whether an Accept-Encoding header allows gzip (an explicit ``gzip;q=0`` refuses it)."""
    quality: dict[str, float] = {}
    for part in accept_encoding.split(","):
        name, _, params = part.partition(";")
        name = name.strip().lower()
        if not name:
            continue
        q = 1.0
        for param in params.split(";"):
            key, _, value = param.partition("=")
            if key.strip().lower() == "q":
                try:
                    q = float(value)
                except ValueError:
                    q = 0.0
        quality[name] = q
    if "gzip" in quality:
        return quality["gzip"] > 0
    return quality.get("*", 0) > 0


def _mount_web_app(app: FastAPI, settings: Settings) -> None:
    """Serve the built web app, with index.html for client-side routes."""
    if settings.spa_dir is None:
        return
    root = Path(settings.spa_dir).resolve()
    index = root / "index.html"
    if not index.is_file():
        structlog.get_logger("app").warning("spa.missing", path=str(root))
        return
    # One compressed copy per file, keyed by modification time and size: a rebuilt file is
    # compressed again (replacing its old copy), never served stale.
    compressed: dict[str, tuple[int, int, bytes]] = {}

    def gzipped(path: Path, mtime_ns: int, size: int) -> bytes:
        cached = compressed.get(str(path))
        if cached is None or cached[:2] != (mtime_ns, size):
            body = gzip.compress(path.read_bytes(), compresslevel=9, mtime=0)
            cached = compressed[str(path)] = (mtime_ns, size, body)
        return cached[2]

    @app.get("/{path:path}", include_in_schema=False)
    async def web_app(path: str, request: Request) -> Response:
        if path.startswith("api/") or path == "mcp" or path.startswith("mcp/"):
            raise ApiError(404, "not_found", "No such API endpoint.")
        candidate = (root / path).resolve()
        if path and candidate.is_file() and candidate.is_relative_to(root):
            headers = (
                {"Cache-Control": "public, max-age=31536000, immutable"}
                if path.startswith("assets/")
                else {"Cache-Control": "no-cache"}
            )
            media_type = _COMPRESSIBLE.get(candidate.suffix.lower())
            stat = candidate.stat()
            if media_type and stat.st_size >= _COMPRESS_MIN_BYTES:
                headers["Vary"] = "Accept-Encoding"
                if _accepts_gzip(request.headers.get("accept-encoding", "")):
                    body = await run_in_threadpool(
                        gzipped, candidate, stat.st_mtime_ns, stat.st_size
                    )
                    headers["Content-Encoding"] = "gzip"
                    return Response(body, media_type=media_type, headers=headers)
            return FileResponse(candidate, headers=headers, media_type=media_type)
        return FileResponse(index, headers={"Cache-Control": "no-cache"})


def create_app() -> FastAPI:
    settings = get_settings()

    app = FastAPI(
        title="Agent Generator API",
        version=__version__,
        summary="Plan, store, run, test, export and publish AI agents.",
        lifespan=lifespan,
        docs_url="/api/docs" if settings.env != "prod" else None,
        redoc_url=None,
        openapi_url="/api/openapi.json",
    )
    install_error_handlers(app)

    # Order matters: the last middleware added runs first.
    app.add_middleware(SecurityMiddleware)
    app.add_middleware(AuditMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[o for o in settings.cors_origins if o.strip() != "*"],
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Request-Id", "Last-Event-ID"],
        expose_headers=["X-Request-Id", "Content-Disposition", "X-Agent-Spec-Hash"],
        max_age=600,
    )

    setup_telemetry(app, settings)

    app.include_router(health.router)
    app.include_router(auth.router)
    app.include_router(auth.legacy_router)
    app.include_router(platform.router)
    app.include_router(account.router)
    app.include_router(providers.router)
    app.include_router(studio.router)
    app.include_router(agents.router)
    app.include_router(agent_resources.router)
    app.include_router(runs.router)
    app.include_router(test_cases.router)
    app.include_router(published.router)
    app.include_router(ollabridge.router)
    app.include_router(ollabridge.legacy_router)
    app.include_router(marketplace.router)
    app.include_router(compatibility.router)
    app.include_router(admin.router)
    app.include_router(drafts.router)
    if settings.mcp_enabled:
        # Must precede the web app's catch-all route.
        mcp_mount.install(app, settings)
    _mount_web_app(app, settings)

    return app


app = create_app()
