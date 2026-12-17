"""Production configuration checks and database migrations."""

from __future__ import annotations

import sqlite3

import pytest
from sqlalchemy import create_engine, inspect

from app.db import models  # noqa: F401
from app.db.base import Base
from app.db.migrate import upgrade
from app.settings import Settings

GOOD = {
    "env": "prod",
    "jwt_secret": "x" * 48,
    "auth_mode": "password",
    "secrets_key": "k",
    "public_url": "https://agents.example.com",
    "cors_origins": ["https://agents.example.com"],
}


def test_a_complete_production_configuration_has_no_problems():
    assert Settings(**GOOD).production_problems() == []


@pytest.mark.parametrize(
    ("override", "fragment"),
    [
        ({"jwt_secret": "change-me-or-the-app-will-yell-at-you"}, "built-in default"),
        ({"jwt_secret": "short"}, "at least 32"),
        ({"auth_mode": "local"}, "no sign-in"),
        ({"auth_mode": "github"}, "AG_GITHUB_CLIENT_ID"),
        ({"secrets_key": None}, "AG_SECRETS_KEY"),
        ({"secrets_backend": "memory"}, "loses secrets"),
        ({"secrets_backend": "vault"}, "AG_VAULT_ADDR"),
        ({"cors_origins": ["*"]}, "explicit origins"),
        ({"public_url": "http://agents.example.com"}, "https://"),
    ],
)
def test_insecure_production_settings_are_reported(override, fragment):
    problems = Settings(**{**GOOD, **override}).production_problems()
    assert any(fragment in p for p in problems), problems


async def test_production_refuses_to_start_with_insecure_settings(set_env):
    from app.main import create_app, lifespan

    set_env(env="prod", auth_mode="local")
    app = create_app()
    with pytest.raises(RuntimeError, match="Refusing to start in production"):
        async with lifespan(app):
            pass


def test_defaults_are_private_by_default(monkeypatch):
    for name in ("AG_ALLOW_PRIVATE_MODEL_URLS", "AG_AUTH_MODE", "AG_WORKER_MODE"):
        monkeypatch.delenv(name, raising=False)
    settings = Settings(_env_file=None)
    assert settings.host == "127.0.0.1"
    assert "*" not in settings.cors_origins
    assert settings.allow_private_tool_urls is False
    assert Settings(_env_file=None, auth_mode="password").private_model_urls_allowed is False
    assert Settings(_env_file=None, auth_mode="local").private_model_urls_allowed is True


# ── migrations ───────────────────────────────────────────────────────


def _schema_problems(path) -> list[str]:
    insp = inspect(create_engine(f"sqlite:///{path}"))
    problems: list[str] = []
    for table in Base.metadata.sorted_tables:
        columns = {c["name"]: c for c in insp.get_columns(table.name)}
        for column in table.columns:
            if column.name not in columns:
                problems.append(f"missing column {table.name}.{column.name}")
            elif bool(columns[column.name]["nullable"]) != bool(column.nullable):
                problems.append(f"nullability differs for {table.name}.{column.name}")
        problems += [f"extra column {table.name}.{n}" for n in columns if n not in table.columns]
        model_indexes = {i.name for i in table.indexes}
        db_indexes = {i["name"] for i in insp.get_indexes(table.name)}
        if model_indexes != db_indexes:
            problems.append(f"indexes differ for {table.name}: {model_indexes ^ db_indexes}")
    extra = (
        set(insp.get_table_names())
        - {t.name for t in Base.metadata.sorted_tables}
        - {"alembic_version"}
    )
    problems += [f"extra table {t}" for t in extra]
    return problems


def test_migrations_build_exactly_the_schema_the_models_describe(tmp_path):
    path = tmp_path / "fresh.sqlite"
    upgrade(f"sqlite+aiosqlite:///{path.as_posix()}")
    assert _schema_problems(path) == []
    upgrade(f"sqlite+aiosqlite:///{path.as_posix()}")  # idempotent


def test_upgrading_a_pre_1_0_database_keeps_its_data(tmp_path):
    path = tmp_path / "legacy.sqlite"
    url = f"sqlite+aiosqlite:///{path.as_posix()}"
    upgrade(url, "0001")
    db = sqlite3.connect(path)
    db.execute(
        "INSERT INTO users (id, provider, provider_user_id, username, role) "
        "VALUES ('u1', 'github', '42', 'octo', 'admin')"
    )
    db.execute(
        "INSERT INTO projects (id, owner_id, name, framework, visibility) "
        "VALUES ('p1', 'u1', 'Old project', 'crewai', 'private')"
    )
    db.execute(
        "INSERT INTO runs (id, project_id, owner_id, status, prompt) "
        "VALUES ('r1', 'p1', 'u1', 'succeeded', 'hi')"
    )
    db.execute(
        "INSERT INTO runs (id, project_id, owner_id, status, prompt) "
        "VALUES ('r2', 'p1', 'u1', 'running', 'hi')"
    )
    db.execute(
        "INSERT INTO run_events (id, run_id, seq, kind, payload, created_at) "
        "VALUES ('e1', 'r1', 1, 'log', '{}', '2025-01-01T00:00:00')"
    )
    db.commit()
    db.close()

    upgrade(url)

    db = sqlite3.connect(path)
    assert db.execute("SELECT username, token_version, disabled FROM users").fetchall() == [
        ("octo", 0, 0)
    ]
    assert db.execute("SELECT name, current_version_id FROM projects").fetchall() == [
        ("Old project", None)
    ]
    runs = dict(db.execute("SELECT id, status FROM runs").fetchall())
    # A run that was in flight under the old in-process engine can never finish.
    assert runs == {"r1": "succeeded", "r2": "failed"}
    assert db.execute("SELECT error_code FROM runs WHERE id = 'r2'").fetchone() == ("worker_lost",)
    assert db.execute("SELECT count(*) FROM run_events").fetchone() == (1,)
    db.close()
    assert _schema_problems(path) == []


def test_a_database_created_before_migrations_existed_is_adopted(tmp_path):
    """Pre-1.0 installs made their tables with create_all and have no alembic_version."""
    path = tmp_path / "unversioned.sqlite"
    url = f"sqlite+aiosqlite:///{path.as_posix()}"
    upgrade(url, "0001")
    db = sqlite3.connect(path)
    db.execute("DROP TABLE alembic_version")
    db.execute(
        "INSERT INTO users (id, provider, provider_user_id, username, role) "
        "VALUES ('u1', 'github', '1', 'a', 'user')"
    )
    db.commit()
    db.close()
    upgrade(url)
    db = sqlite3.connect(path)
    assert db.execute("SELECT count(*) FROM users").fetchone() == (1,)
    db.close()
    assert _schema_problems(path) == []


async def test_service_start_applies_migrations(tmp_path, set_env):
    from app.main import create_app, lifespan

    path = tmp_path / "boot.sqlite"
    set_env(database_url=f"sqlite+aiosqlite:///{path.as_posix()}", worker_mode="off")
    async with lifespan(create_app()):
        pass
    assert _schema_problems(path) == []
