"""Secrets: encrypted at rest, write-only through the API, scoped per agent."""

from __future__ import annotations

import sqlite3

import pytest
from cryptography.fernet import Fernet

from app.secrets import db as secrets_db
from app.secrets import get_secrets_backend
from app.secrets.factory import get_secrets_backend as backend_factory
from app.settings import get_settings

from .conftest import create_agent

VALUE = "https://hooks.example.com/T000/B000/very-secret-token"


def _database_path() -> str:
    return get_settings().database_url.split("///", 1)[1]


async def test_values_are_encrypted_in_the_database(client):
    backend = get_secrets_backend()
    assert backend.name == "db"
    await backend.put("agent-1", "AGENT_WEBHOOK_URL", VALUE)
    assert await backend.get("agent-1", "AGENT_WEBHOOK_URL") == VALUE
    raw = (
        sqlite3.connect(_database_path())
        .execute("SELECT scope, key, ciphertext FROM stored_secrets")
        .fetchall()
    )
    assert len(raw) == 1 and raw[0][:2] == ("agent-1", "AGENT_WEBHOOK_URL")
    assert VALUE not in raw[0][2] and "very-secret-token" not in raw[0][2]
    with open(_database_path(), "rb") as handle:  # noqa: ASYNC230 — a test
        assert b"very-secret-token" not in handle.read()


async def test_secrets_survive_a_restart_and_need_the_same_key(client, set_env):
    key = Fernet.generate_key().decode()
    set_env(secrets_key=key)
    secrets_db.reset_key_cache()
    await get_secrets_backend().put("agent-1", "TOKEN", VALUE)

    backend_factory.cache_clear()  # "restart"
    secrets_db.reset_key_cache()
    assert await get_secrets_backend().get("agent-1", "TOKEN") == VALUE

    set_env(secrets_key=Fernet.generate_key().decode())
    secrets_db.reset_key_cache()
    with pytest.raises(secrets_db.SecretsKeyError):
        await get_secrets_backend().get("agent-1", "TOKEN")


async def test_a_ciphertext_cannot_be_moved_to_another_scope(client):
    backend = get_secrets_backend()
    await backend.put("agent-1", "TOKEN", VALUE)
    db = sqlite3.connect(_database_path())
    db.execute("UPDATE stored_secrets SET scope = 'agent-2'")
    db.commit()
    db.close()
    with pytest.raises(secrets_db.SecretsKeyError):
        await backend.get("agent-2", "TOKEN")


async def test_production_never_generates_a_key(client, set_env):
    set_env(env="prod")
    secrets_db.reset_key_cache()
    with pytest.raises(secrets_db.SecretsKeyError):
        await get_secrets_backend().put("agent-1", "TOKEN", VALUE)


async def test_api_stores_lists_and_deletes_without_ever_returning_values(client, alice):
    agent = await create_agent(client, alice)
    base = f"/api/v1/agents/{agent['id']}/secrets"
    put = await client.put(f"{base}/AGENT_WEBHOOK_URL", json={"value": VALUE}, headers=alice)
    assert put.status_code == 200 and put.json() == {"key": "AGENT_WEBHOOK_URL", "version": 1}
    again = await client.put(
        f"{base}/AGENT_WEBHOOK_URL", json={"value": VALUE + "2"}, headers=alice
    )
    assert again.json()["version"] == 2
    listed = await client.get(base, headers=alice)
    assert listed.json() == {"required": [], "items": [{"key": "AGENT_WEBHOOK_URL", "version": 2}]}
    assert VALUE not in listed.text and VALUE not in put.text
    # There is no endpoint that reads a value back.
    assert (await client.get(f"{base}/AGENT_WEBHOOK_URL", headers=alice)).status_code == 405
    detail = await client.get(f"/api/v1/agents/{agent['id']}", headers=alice)
    assert detail.json()["secrets_set"] == ["AGENT_WEBHOOK_URL"] and VALUE not in detail.text
    assert (await client.delete(f"{base}/AGENT_WEBHOOK_URL", headers=alice)).status_code == 204
    assert (await client.delete(f"{base}/AGENT_WEBHOOK_URL", headers=alice)).status_code == 404


@pytest.mark.parametrize(
    "name",
    [
        "lowercase",
        "1STARTS_WITH_DIGIT",
        "HAS-DASH",
        "AG_JWT_SECRET",
        "AGENT_LLM_API_KEY",
        "PATH",
        "PYTHONPATH",
        "LD_PRELOAD",
    ],
)
async def test_secret_names_are_restricted(client, alice, name):
    agent = await create_agent(client, alice)
    reply = await client.put(
        f"/api/v1/agents/{agent['id']}/secrets/{name}", json={"value": "x"}, headers=alice
    )
    assert reply.status_code == 422
    assert reply.json()["error"]["code"] in ("secret_name_invalid", "secret_name_reserved")


async def test_secrets_are_private_to_the_agents_owner(client, alice, bob):
    agent = await create_agent(client, alice)
    base = f"/api/v1/agents/{agent['id']}/secrets"
    await client.put(f"{base}/TOKEN", json={"value": VALUE}, headers=alice)
    assert (await client.get(base, headers=bob)).status_code == 404
    assert (
        await client.put(f"{base}/TOKEN", json={"value": "hijack"}, headers=bob)
    ).status_code == 404
    assert (await client.delete(f"{base}/TOKEN", headers=bob)).status_code == 404
    assert await get_secrets_backend().get(agent["id"], "TOKEN") == VALUE


async def test_deleting_an_agent_deletes_its_secrets(client, alice):
    agent = await create_agent(client, alice)
    await client.put(
        f"/api/v1/agents/{agent['id']}/secrets/TOKEN", json={"value": VALUE}, headers=alice
    )
    assert (await client.delete(f"/api/v1/agents/{agent['id']}", headers=alice)).status_code == 204
    assert await get_secrets_backend().list(agent["id"]) == []
