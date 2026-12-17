"""Apply database migrations.

``python -m app.db.migrate`` upgrades the configured database to the latest revision.
The service does the same at startup when ``AG_AUTO_MIGRATE`` is on.
"""

from __future__ import annotations

import asyncio
from pathlib import Path

from alembic import command
from alembic.config import Config

MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"


def alembic_config(database_url: str | None = None) -> Config:
    config = Config()
    config.set_main_option("script_location", str(MIGRATIONS_DIR))
    if database_url:
        # '%' is interpolation syntax for configparser.
        config.set_main_option("sqlalchemy.url", database_url.replace("%", "%%"))
    return config


def upgrade(database_url: str | None = None, revision: str = "head") -> None:
    """Blocking. Must not be called from a running event loop — use :func:`upgrade_async`."""
    command.upgrade(alembic_config(database_url), revision)


async def upgrade_async(database_url: str | None = None, revision: str = "head") -> None:
    await asyncio.to_thread(upgrade, database_url, revision)


if __name__ == "__main__":  # pragma: no cover
    upgrade()
    print("database is up to date")
