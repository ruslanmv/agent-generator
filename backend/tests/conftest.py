"""Shared fixtures.

Every test gets its own SQLite file, data directory and settings. Model calls go to
``ScriptedModel`` — a deterministic TEST DOUBLE of an OpenAI-compatible endpoint
(``agent_generator.testing.scripted_model``). Everything else is real: the API, the
database, the run supervisor and the worker subprocesses.
"""

from __future__ import annotations

import asyncio
import os
import time
from collections.abc import AsyncIterator, Iterator
from typing import Any

import pytest

# Defaults for anything imported before the per-test fixture runs.
os.environ.setdefault("AG_ENV", "test")
os.environ.setdefault(
    "AG_JWT_SECRET", "test-secret-not-for-prod-but-long-enough-to-clear-rfc-7518-32-byte-minimum"
)

from agent_generator.testing.scripted_model import MODEL_ID, ScriptedModel

TERMINAL = {"succeeded", "failed", "cancelled", "timed_out"}


def _clear_caches() -> None:
    from app.db.session import get_engine, get_sessionmaker
    from app.secrets import db as secrets_db
    from app.secrets.factory import get_secrets_backend
    from app.security.ratelimit import limiter
    from app.settings import get_settings

    get_settings.cache_clear()
    get_engine.cache_clear()
    get_sessionmaker.cache_clear()
    get_secrets_backend.cache_clear()
    secrets_db.reset_key_cache()
    limiter.reset()


@pytest.fixture(autouse=True)
async def _isolated_environment(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[None]:
    env = {
        "AG_ENV": "test",
        "AG_DATABASE_URL": f"sqlite+aiosqlite:///{(tmp_path / 'test.sqlite').as_posix()}",
        "AG_DATA_DIR": str(tmp_path / "data"),
        "AG_PUBLIC_URL": "http://testserver",
        "AG_AUTH_MODE": "password",
        "AG_SECRETS_BACKEND": "db",
        "AG_WORKER_MODE": "embedded",
        # The scripted model listens on 127.0.0.1.
        "AG_ALLOW_PRIVATE_MODEL_URLS": "true",
        "AG_MODEL_REQUEST_TIMEOUT_SECONDS": "30",
    }
    for key in list(os.environ):
        if key.startswith("AG_") and key not in ("AG_JWT_SECRET",):
            monkeypatch.delenv(key, raising=False)
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    _clear_caches()
    yield
    from app.db.session import dispose_engine
    from app.services import execution

    supervisor = execution.get_supervisor()
    if supervisor is not None:
        await supervisor.stop()
        execution.set_supervisor(None)
    await dispose_engine()
    _clear_caches()


@pytest.fixture
def set_env(monkeypatch: pytest.MonkeyPatch) -> Any:
    """Change AG_* settings inside a test (clears the settings cache)."""

    def _set(**values: str) -> None:
        from app.settings import get_settings

        for key, value in values.items():
            monkeypatch.setenv(f"AG_{key.upper()}", value)
        get_settings.cache_clear()

    return _set


@pytest.fixture
async def client() -> AsyncIterator[Any]:
    """HTTP client bound to a fresh application and database."""
    from httpx import ASGITransport, AsyncClient

    from app.db.session import init_models
    from app.main import create_app

    await init_models()
    async with AsyncClient(
        transport=ASGITransport(app=create_app()), base_url="http://testserver"
    ) as c:
        yield c


@pytest.fixture
async def supervisor(client: Any) -> AsyncIterator[Any]:
    """A running run supervisor (the real one), as the service starts it."""
    from app.services import execution

    sup = execution.Supervisor()
    execution.set_supervisor(sup)
    await sup.start()
    yield sup
    await sup.stop()
    execution.set_supervisor(None)


@pytest.fixture
def model() -> Iterator[ScriptedModel]:
    """Scripted model server — TEST DOUBLE for an LLM provider."""
    with ScriptedModel() as server:
        yield server


@pytest.fixture
async def make_user() -> Any:
    """Factory: create a user row and return ``(user_id, auth headers)``."""
    from app.db.models.user import User
    from app.db.session import get_sessionmaker
    from app.security.jwt import issue_token

    async def _make(username: str = "alice", role: str = "user") -> tuple[str, dict[str, str]]:
        async with get_sessionmaker()() as session:
            user = User(
                provider="password",
                provider_user_id=f"{username}@example.com",
                username=username,
                email=f"{username}@example.com",
                avatar_url=None,
                role=role,
            )
            session.add(user)
            await session.commit()
            uid = user.id
        token = issue_token(subject=uid, role=role, typ="access")
        return uid, {"Authorization": f"Bearer {token}"}

    return _make


@pytest.fixture
async def alice(make_user: Any) -> dict[str, str]:
    return (await make_user("alice"))[1]


@pytest.fixture
async def bob(make_user: Any) -> dict[str, str]:
    return (await make_user("bob"))[1]


def base_spec(**overrides: Any) -> dict[str, Any]:
    spec: dict[str, Any] = {
        "name": "helper",
        "description": "A helpful agent",
        "framework": "langgraph",
        "llm": {
            "provider": "openai-compatible",
            "model": MODEL_ID,
            "temperature": 0.0,
            "max_tokens": 256,
        },
        "instructions": "Be brief.",
        "agents": [
            {"id": "assistant", "role": "Assistant", "goal": "Help", "backstory": "", "tools": []}
        ],
        "tasks": [
            {
                "id": "respond",
                "description": "Respond to the user.",
                "agent_id": "assistant",
                "expected_output": "An answer",
                "depends_on": [],
            }
        ],
        "tools": [],
    }
    spec.update(overrides)
    return spec


def with_tools(spec: dict[str, Any], *tools: str | dict[str, Any]) -> dict[str, Any]:
    entries = [t if isinstance(t, dict) else {"id": t, "template": t, "inputs": {}} for t in tools]
    spec["tools"] = entries
    spec["agents"][0]["tools"] = [t["id"] for t in entries]
    return spec


async def connect(client: Any, headers: dict[str, str], model: ScriptedModel, **extra: Any) -> str:
    """Create a model connection that points at the scripted model."""
    body = {"name": "Scripted", "kind": "local", "base_url": model.base_url, **extra}
    reply = await client.post("/api/v1/providers", json=body, headers=headers)
    assert reply.status_code == 201, reply.text
    return reply.json()["id"]


async def create_agent(
    client: Any,
    headers: dict[str, str],
    model: ScriptedModel | None = None,
    spec: dict[str, Any] | None = None,
) -> dict[str, Any]:
    body: dict[str, Any] = {"spec": spec or base_spec()}
    if model is not None:
        body["connection_id"] = await connect(client, headers, model)
    reply = await client.post("/api/v1/agents", json=body, headers=headers)
    assert reply.status_code == 201, reply.text
    return reply.json()


async def wait_for(
    client: Any,
    headers: dict[str, str],
    run_id: str,
    *,
    until: set[str] | None = None,
    timeout: float = 40.0,  # noqa: ASYNC109 — a polling deadline
) -> dict[str, Any]:
    """Poll a run until it reaches one of ``until`` (default: any terminal state)."""
    wanted = until or TERMINAL
    deadline = time.monotonic() + timeout
    while True:
        reply = await client.get(f"/api/v1/runs/{run_id}", headers=headers)
        assert reply.status_code == 200, reply.text
        run = reply.json()
        if run["status"] in wanted:
            return run
        if time.monotonic() > deadline:
            raise AssertionError(f"run stuck in {run['status']!r}: {run}")
        await asyncio.sleep(0.1)


async def events_of(client: Any, headers: dict[str, str], run_id: str) -> list[dict[str, Any]]:
    reply = await client.get(f"/api/v1/runs/{run_id}/events?limit=1000", headers=headers)
    assert reply.status_code == 200, reply.text
    return reply.json()["events"]
