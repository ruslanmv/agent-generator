"""FastAPI application factory.

``create_app`` wires settings, logging, middleware and routers. ASGI servers import
``app.main:app``.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

import structlog
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response

from app import __version__
from app.api import (
    admin,
    agent_resources,
    agents,
    auth,
    compatibility,
    health,
    marketplace,
    ollabridge,
    platform,
    providers,
    published,
    runs,
)
from app.db.migrate import upgrade_async
from app.db.session import dispose_engine
from app.errors import ApiError, install_error_handlers
from app.logging import configure_logging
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
    )
    try:
        yield
    finally:
        if supervisor is not None:
            await supervisor.stop()
            execution.set_supervisor(None)
        await dispose_engine()
        log.info("service.stop", service=settings.service_name)


def _mount_web_app(app: FastAPI, settings: Settings) -> None:
    """Serve the built web app, with index.html for client-side routes."""
    if settings.spa_dir is None:
        return
    root = Path(settings.spa_dir).resolve()
    index = root / "index.html"
    if not index.is_file():
        structlog.get_logger("app").warning("spa.missing", path=str(root))
        return

    @app.get("/{path:path}", include_in_schema=False)
    async def web_app(path: str) -> Response:
        if path.startswith("api/"):
            raise ApiError(404, "not_found", "No such API endpoint.")
        candidate = (root / path).resolve()
        if path and candidate.is_file() and candidate.is_relative_to(root):
            headers = (
                {"Cache-Control": "public, max-age=31536000, immutable"}
                if path.startswith("assets/")
                else {"Cache-Control": "no-cache"}
            )
            return FileResponse(candidate, headers=headers)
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
    app.include_router(providers.router)
    app.include_router(agents.router)
    app.include_router(agent_resources.router)
    app.include_router(runs.router)
    app.include_router(published.router)
    app.include_router(ollabridge.router)
    app.include_router(ollabridge.legacy_router)
    app.include_router(marketplace.router)
    app.include_router(compatibility.router)
    app.include_router(admin.router)
    _mount_web_app(app, settings)

    return app


app = create_app()
