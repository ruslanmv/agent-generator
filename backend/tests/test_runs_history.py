"""Run options (expected and pinned versions) and History filters on GET /runs.

The model is the scripted TEST DOUBLE; the queue, supervisor and worker are real.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import func, select, update

from app.db.models.run import Run
from app.db.session import get_sessionmaker

from .conftest import base_spec, create_agent, wait_for


async def _start(client: Any, headers: dict[str, str], agent_id: str, **body: Any) -> Any:
    return await client.post(f"/api/v1/agents/{agent_id}/runs", json=body, headers=headers)


async def _run_count() -> int:
    async with get_sessionmaker()() as session:
        return int((await session.execute(select(func.count()).select_from(Run))).scalar_one())


# ── expected version ─────────────────────────────────────────────────


async def test_expected_version_is_checked_before_the_run_is_queued(client, alice, model):
    agent = await create_agent(client, alice, model)
    await client.patch(
        f"/api/v1/agents/{agent['id']}", json={"spec": base_spec(instructions="v2")}, headers=alice
    )
    stale = await _start(client, alice, agent["id"], input="hi", expected_version=1)
    assert stale.status_code == 409
    error = stale.json()["error"]
    assert error["code"] == "version_mismatch"
    assert error["details"] == {"current_version": 2, "expected_version": 1}
    assert await _run_count() == 0  # nothing was queued

    chat = await client.post(
        f"/api/v1/agents/{agent['id']}/chat",
        json={"message": "hi", "expected_version": 1},
        headers=alice,
    )
    assert chat.status_code == 409 and chat.json()["error"]["code"] == "version_mismatch"

    fresh = await _start(client, alice, agent["id"], input="hi", expected_version=2)
    assert fresh.status_code == 202 and fresh.json()["version"] == 2


async def test_a_pinned_older_version_runs_exactly_that_specification(
    client, supervisor, alice, model
):
    agent = await create_agent(client, alice, model, base_spec(instructions="Answer in English."))
    await client.patch(
        f"/api/v1/agents/{agent['id']}",
        json={"spec": base_spec(instructions="Answer in French.")},
        headers=alice,
    )
    started = await _start(client, alice, agent["id"], input="hi [[notools]]", version=1)
    assert started.status_code == 202 and started.json()["version"] == 1
    await wait_for(client, alice, started.json()["id"])
    system = model.requests[-1]["messages"][0]["content"]
    assert "Answer in English." in system and "French" not in system

    missing = await _start(client, alice, agent["id"], input="hi", version=7)
    assert missing.status_code == 404 and missing.json()["error"]["code"] == "version_not_found"


async def test_run_options_are_owner_scoped(client, alice, bob, model):
    agent = await create_agent(client, alice, model)
    reply = await _start(client, bob, agent["id"], input="hi", expected_version=1, dry_run=True)
    assert reply.status_code == 404


# ── History filters ──────────────────────────────────────────────────


async def _seed(client: Any, alice: dict[str, str], model: Any) -> tuple[dict, dict, list[str]]:
    """Queue runs without executing them, then give them outputs, kinds and dates."""
    first = await create_agent(client, alice, model)
    second = await create_agent(client, alice, model)
    ids = []
    for agent, text in (
        (first, "Refund policy for 100% of orders"),
        (first, "Shipping times to Norway"),
        (second, "Draft a reply about_underscores"),
    ):
        reply = await _start(client, alice, agent["id"], input=text)
        assert reply.status_code == 202, reply.text
        ids.append(reply.json()["id"])
    now = datetime(2026, 12, 10, 12, 0, 0)
    async with get_sessionmaker()() as session:
        for index, (run_id, kind, output) in enumerate(
            (
                (ids[0], "run", "Refunds are issued within 14 days."),
                (ids[1], "test", "Delivery takes 3 to 5 days."),
                (ids[2], "chat", None),
            )
        ):
            await session.execute(
                update(Run)
                .where(Run.id == run_id)
                .values(
                    kind=kind,
                    output=output,
                    status="succeeded" if output else "failed",
                    created_at=now - timedelta(days=index * 3),
                )
            )
        await session.commit()
    return first, second, ids


async def _ids(client: Any, headers: dict[str, str], **query: Any) -> list[str]:
    reply = await client.get("/api/v1/runs", params=query, headers=headers)
    assert reply.status_code == 200, reply.text
    return [run["id"] for run in reply.json()]


async def test_history_search_matches_input_and_output_literally(client, alice, model):
    _, _, ids = await _seed(client, alice, model)
    assert await _ids(client, alice, q="refund") == [ids[0]]  # input, case-insensitive
    assert await _ids(client, alice, q="3 to 5 days") == [ids[1]]  # output
    assert await _ids(client, alice, q="100%") == [ids[0]]  # % is literal
    assert await _ids(client, alice, q="about_under") == [ids[2]]  # _ is literal
    assert await _ids(client, alice, q="a_out") == []
    assert await _ids(client, alice, q="   ") == ids  # blank search is no search
    too_long = await client.get("/api/v1/runs", params={"q": "x" * 201}, headers=alice)
    assert too_long.status_code == 422


async def test_history_filters_by_kind_status_agent_and_dates(client, alice, model):
    first, second, ids = await _seed(client, alice, model)
    assert await _ids(client, alice, kind="test") == [ids[1]]
    assert await _ids(client, alice, kind="chat", status="failed") == [ids[2]]
    assert await _ids(client, alice, agent_id=first["id"]) == [ids[0], ids[1]]
    # created: ids[0] 2026-12-10, ids[1] 2026-12-07, ids[2] 2026-12-04 (12:00 UTC)
    assert await _ids(client, alice, since="2026-12-07") == [ids[0], ids[1]]
    assert await _ids(client, alice, until="2026-12-07") == [ids[1], ids[2]]  # whole day
    assert await _ids(client, alice, since="2026-12-05", until="2026-12-08") == [ids[1]]
    assert await _ids(client, alice, until="2026-12-07T12:00:00Z") == [ids[2]]  # exclusive
    assert await _ids(client, alice, since="2026-12-07T13:00:00+01:00") == [ids[0], ids[1]]
    bad = await client.get("/api/v1/runs", params={"since": "last week"}, headers=alice)
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "invalid_date"
    bad_kind = await client.get("/api/v1/runs", params={"kind": "cron"}, headers=alice)
    assert bad_kind.status_code == 422
    paged = await _ids(client, alice, limit=1, offset=1)
    assert paged == [ids[1]]
    assert second["id"]


async def test_history_filters_by_version_within_one_agent(client, alice, model):
    agent = await create_agent(client, alice, model)
    v1 = (await _start(client, alice, agent["id"], input="on v1")).json()["id"]
    await client.patch(
        f"/api/v1/agents/{agent['id']}", json={"spec": base_spec(instructions="v2")}, headers=alice
    )
    v2 = (await _start(client, alice, agent["id"], input="on v2")).json()["id"]
    assert await _ids(client, alice, agent_id=agent["id"], version=1) == [v1]
    assert await _ids(client, alice, agent_id=agent["id"], version=2) == [v2]
    needs_agent = await client.get("/api/v1/runs", params={"version": 1}, headers=alice)
    assert needs_agent.status_code == 422
    assert needs_agent.json()["error"]["code"] == "agent_required"


async def test_history_never_shows_another_users_runs(client, alice, bob, model):
    first, _, _ = await _seed(client, alice, model)
    assert await _ids(client, bob) == []
    assert await _ids(client, bob, q="refund") == []
    assert await _ids(client, bob, agent_id=first["id"]) == []
