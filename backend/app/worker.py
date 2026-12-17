"""Standalone run worker: ``python -m app.worker``.

Use with ``AG_WORKER_MODE=external`` to execute runs outside the API process (for
example a separate container). Several workers can share one database: a run is
claimed by exactly one of them.
"""

from __future__ import annotations

import asyncio
import contextlib
import signal

import structlog

from app.db.migrate import upgrade_async
from app.db.session import dispose_engine
from app.logging import configure_logging
from app.services.execution import Supervisor
from app.settings import get_settings


async def main() -> None:
    settings = get_settings()
    configure_logging(level=settings.log_level, json=settings.env == "prod")
    log = structlog.get_logger("worker")
    if settings.env == "prod":
        problems = settings.production_problems()
        if problems:
            raise SystemExit("Refusing to start: " + " ".join(problems))
    if settings.auto_migrate:
        await upgrade_async()
    supervisor = Supervisor()
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for name in ("SIGINT", "SIGTERM"):
        with contextlib.suppress(NotImplementedError, AttributeError, ValueError):
            loop.add_signal_handler(getattr(signal, name), stop.set)
    await supervisor.start()
    log.info("worker.ready", worker_id=supervisor.worker_id)
    try:
        await stop.wait()
    except (KeyboardInterrupt, asyncio.CancelledError):  # pragma: no cover
        pass
    finally:
        await supervisor.stop()
        await dispose_engine()


if __name__ == "__main__":  # pragma: no cover
    asyncio.run(main())
