"""Check that the Alembic migrations produce exactly the schema the ORM models describe.

    cd backend && ../.venv/Scripts/python.exe ../scripts/dev/check_migrations.py
    cd backend && python ../scripts/dev/check_migrations.py postgresql+asyncpg://user:pw@host/db

With no argument it migrates a fresh temporary SQLite file. Compares columns,
nullability and indexes table by table. Exit code 1 when anything differs.
Run it after adding a model column or a migration.
"""

from __future__ import annotations

import sys
import tempfile
from pathlib import Path

from app.db import models  # noqa: F401 — registers every table on Base.metadata
from app.db.base import Base
from app.db.migrate import upgrade
from sqlalchemy import create_engine, inspect


def sync_url(url: str) -> str:
    """The inspector needs a synchronous driver (PostgreSQL: install psycopg2)."""
    return url.replace("+aiosqlite", "").replace("+asyncpg", "")


def main() -> int:
    if len(sys.argv) > 1:
        url = sys.argv[1]
    else:
        path = Path(tempfile.mkdtemp()) / "migrations.sqlite"
        url = f"sqlite+aiosqlite:///{path.as_posix()}"
    upgrade(url)
    inspector = inspect(create_engine(sync_url(url)))

    problems: list[str] = []
    for table in Base.metadata.sorted_tables:
        columns = {c["name"]: c for c in inspector.get_columns(table.name)}
        for column in table.columns:
            if column.name not in columns:
                problems.append(f"missing column {table.name}.{column.name}")
            elif bool(columns[column.name]["nullable"]) != bool(column.nullable):
                problems.append(f"nullability differs: {table.name}.{column.name}")
        problems += [f"extra column {table.name}.{name}" for name in columns if name not in table.columns]
        model_indexes = {i.name for i in table.indexes}
        db_indexes = {i["name"] for i in inspector.get_indexes(table.name)}
        problems += [f"index missing: {table.name}.{name}" for name in model_indexes - db_indexes]
        problems += [f"extra index: {table.name}.{name}" for name in db_indexes - model_indexes]

    known = {t.name for t in Base.metadata.sorted_tables} | {"alembic_version"}
    problems += [f"extra table: {name}" for name in set(inspector.get_table_names()) - known]
    print(f"tables: {len(inspector.get_table_names())}")
    for problem in problems:
        print("  -", problem)
    print("OK: migrations match the models" if not problems else f"{len(problems)} difference(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
