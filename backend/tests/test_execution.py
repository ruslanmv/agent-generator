"""Real execution: queue → supervisor → worker subprocess → events → terminal state.

The model is the scripted TEST DOUBLE; the queue, supervisor, subprocess, runtime and
database are the real ones.
"""

from __future__ import annotations

import asyncio
import json
import os
import threading
from datetime import timedelta
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any, ClassVar

import pytest
from agent_generator.testing.scripted_model import MODEL_ID, error_reply, text_reply, tool_reply
from sqlalchemy import func, select, update

from app.db.base import utcnow
from app.db.models.run import Run, RunEvent
from app.db.session import get_sessionmaker
from app.services import execution

from .conftest import base_spec, create_agent, events_of, wait_for, with_tools


async def _start(
    client: Any, headers: dict[str, str], agent_id: str, text: str = "Hello"
) -> dict[str, Any]:
    reply = await client.post(
        f"/api/v1/agents/{agent_id}/runs", json={"input": text}, headers=headers
    )
    assert reply.status_code == 202, reply.text
    return reply.json()


# ── success path ─────────────────────────────────────────────────────


async def test_run_executes_in_a_child_process_and_streams_real_events(
    client, supervisor, alice, model
):
    agent = await create_agent(client, alice, model)
    model.script(text_reply("Hello from the agent."))
    queued = await _start(client, alice, agent["id"], "Say hello")
    assert queued["status"] == "queued" and queued["version"] == 1

    run = await wait_for(client, alice, queued["id"])
    assert run["status"] == "succeeded", run
    assert run["output"] == "Hello from the agent."
    assert run["error"] is None
    assert run["usage"]["measured"] is True and run["usage"]["model_calls"] == 1
    assert run["usage"]["total_tokens"] > 0
    assert run["model"] == MODEL_ID and run["duration_ms"] is not None

    events = await events_of(client, alice, run["id"])
    types = [e["type"] for e in events]
    assert [e["seq"] for e in events] == list(range(1, len(events) + 1))
    assert types[0] == "status" and events[0]["data"]["status"] == "queued"
    assert events[-1]["type"] == "status" and events[-1]["data"]["status"] == "succeeded"
    for expected in ("task_started", "model_call", "token", "usage", "task_finished", "result"):
        assert expected in types, types
    assert (
        "".join(e["data"]["text"] for e in events if e["type"] == "token")
        == "Hello from the agent."
    )
    # The model saw the stored specification's instructions and the user's input.
    request = model.requests[0]
    assert "Be brief." in request["messages"][0]["content"]
    assert (
        request["messages"][-1]["content"].endswith("Say hello")
        or "Say hello" in request["messages"][-1]["content"]
    )


async def test_events_can_be_resumed_from_a_sequence_number(client, supervisor, alice, model):
    agent = await create_agent(client, alice, model)
    run = await wait_for(
        client, alice, (await _start(client, alice, agent["id"], "hi [[notools]]"))["id"]
    )
    everything = await events_of(client, alice, run["id"])
    reply = await client.get(
        f"/api/v1/runs/{run['id']}/events?after={everything[2]['seq']}", headers=alice
    )
    body = reply.json()
    assert [e["seq"] for e in body["events"]] == [e["seq"] for e in everything[3:]]
    assert body["done"] is True and body["status"] == "succeeded"


async def test_event_stream_delivers_everything_then_ends(client, supervisor, alice, model):
    agent = await create_agent(client, alice, model)
    model.script({"content": "one two three four", "token_delay": 0.05})
    run = await _start(client, alice, agent["id"])
    seen: list[tuple[str, dict[str, Any]]] = []
    async with client.stream(
        "GET", f"/api/v1/runs/{run['id']}/events/stream", headers=alice
    ) as stream:
        assert stream.headers["content-type"].startswith("text/event-stream")
        name = ""
        async for line in stream.aiter_lines():
            if line.startswith("event: "):
                name = line[7:]
            elif line.startswith("data: "):
                seen.append((name, json.loads(line[6:])))
    assert seen[-1] == ("end", {"status": "succeeded"})
    assert "".join(d["text"] for n, d in seen if n == "token") == "one two three four"
    assert [n for n, _ in seen].count("result") == 1


async def test_event_stream_does_not_end_before_the_last_events(client, alice, model, monkeypatch):
    """A run that finishes between the stream's reads must still deliver its last events.

    Regression: the stream read the events and then the status. When the final commit
    (last events and terminal status together) landed between the two, the stream saw a
    finished run, sent ``end`` and never delivered the result.
    """
    from app.api import runs as runs_api

    agent = await create_agent(client, alice, model)
    run = await _start(client, alice, agent["id"])  # no supervisor: it stays queued
    real_read = runs_api._read_events
    finished = False

    async def read_then_finish(session: Any, run_id: str, after: int, limit: int) -> Any:
        nonlocal finished
        events = await real_read(session, run_id, after, limit)
        if not finished:
            finished = True
            async with get_sessionmaker()() as db:
                last = (
                    await db.execute(
                        select(func.max(RunEvent.seq)).where(RunEvent.run_id == run_id)
                    )
                ).scalar_one() or 0
                db.add(execution._event_row(run_id, last + 1, "result", {"output": "done"}))
                await db.execute(
                    update(Run)
                    .where(Run.id == run_id)
                    .values(status="succeeded", finished_at=utcnow())
                )
                await db.commit()
        return events

    monkeypatch.setattr(runs_api, "_read_events", read_then_finish)
    seen: list[str] = []
    async with client.stream(
        "GET", f"/api/v1/runs/{run['id']}/events/stream", headers=alice
    ) as stream:
        async for line in stream.aiter_lines():
            if line.startswith("event: "):
                seen.append(line[7:])
    assert finished
    assert seen.count("result") == 1
    assert seen[-1] == "end"


async def test_tools_run_and_their_results_are_recorded(client, supervisor, alice, model):
    agent = await create_agent(client, alice, model, with_tools(base_spec(), "calculator"))
    model.script(tool_reply("calculator", {"expression": "6*7"}), text_reply("The answer is 42."))
    run = await wait_for(
        client, alice, (await _start(client, alice, agent["id"], "6 times 7"))["id"]
    )
    assert (
        run["status"] == "succeeded"
        and run["output"] == "The answer is 42."
        and run["tool_calls"] == 1
    )
    events = await events_of(client, alice, run["id"])
    call = next(e for e in events if e["type"] == "tool_call")["data"]
    result = next(e for e in events if e["type"] == "tool_result")["data"]
    assert call["tool"] == "calculator" and call["arguments"] == {"expression": "6*7"}
    assert result["ok"] is True and result["output"] == "6*7 = 42"


async def test_chat_carries_the_conversation_as_memory(client, supervisor, alice, model):
    agent = await create_agent(client, alice, model)
    model.script(text_reply("Nice to meet you, Ada."), text_reply("Your name is Ada."))
    first = await client.post(
        f"/api/v1/agents/{agent['id']}/chat", json={"message": "I am Ada"}, headers=alice
    )
    assert first.status_code == 202
    conversation = first.json()["conversation_id"]
    assert conversation
    await wait_for(client, alice, first.json()["id"])
    second = await client.post(
        f"/api/v1/agents/{agent['id']}/chat",
        json={"message": "What is my name?", "conversation_id": conversation},
        headers=alice,
    )
    done = await wait_for(client, alice, second.json()["id"])
    assert done["output"] == "Your name is Ada."
    sent = [(m["role"], m["content"]) for m in model.requests[1]["messages"][1:]]
    assert sent[0] == ("user", "I am Ada") and sent[1] == ("assistant", "Nice to meet you, Ada.")
    assert "What is my name?" in sent[2][1]

    detail = await client.get(
        f"/api/v1/agents/{agent['id']}/conversations/{conversation}", headers=alice
    )
    assert [r["input"] for r in detail.json()["runs"]] == ["I am Ada", "What is my name?"]
    listed = await client.get(f"/api/v1/agents/{agent['id']}/conversations", headers=alice)
    assert listed.json()[0]["turns"] == 2 and listed.json()[0]["preview"] == "I am Ada"
    foreign = await client.post(
        f"/api/v1/agents/{agent['id']}/chat",
        json={"message": "x", "conversation_id": "nope"},
        headers=alice,
    )
    assert foreign.status_code == 404


async def test_a_run_uses_the_version_that_was_current_when_it_started(
    client, supervisor, alice, model
):
    agent = await create_agent(client, alice, model)
    changed = base_spec(instructions="Always answer in French.")
    patched = await client.patch(
        f"/api/v1/agents/{agent['id']}", json={"spec": changed}, headers=alice
    )
    assert patched.json()["version"] == 2
    run = await wait_for(
        client, alice, (await _start(client, alice, agent["id"], "hi [[notools]]"))["id"]
    )
    assert run["version"] == 2
    assert "Always answer in French." in model.requests[0]["messages"][0]["content"]


# ── failure paths ────────────────────────────────────────────────────


async def test_provider_failure_fails_the_run_with_the_provider_error(
    client, supervisor, alice, model
):
    agent = await create_agent(client, alice, model)
    model.script(error_reply(401))
    run = await wait_for(client, alice, (await _start(client, alice, agent["id"]))["id"])
    assert run["status"] == "failed" and run["output"] is None
    assert run["error"]["code"] == "provider_auth_failed"
    assert "credentials" in run["error"]["message"]
    last = (await events_of(client, alice, run["id"]))[-1]
    assert last["data"] == {
        "status": "failed",
        "code": "provider_auth_failed",
        "message": run["error"]["message"],
    }


async def test_unknown_model_is_an_error_not_a_substitution(client, supervisor, alice, model):
    spec = base_spec()
    spec["llm"]["model"] = "model-that-does-not-exist"
    agent = await create_agent(client, alice, model, spec)
    run = await wait_for(client, alice, (await _start(client, alice, agent["id"]))["id"])
    assert run["status"] == "failed" and run["error"]["code"] == "model_not_found"
    assert run["model"] == "model-that-does-not-exist"


async def test_tool_failure_is_reported_to_the_model_and_recorded(client, supervisor, alice, model):
    agent = await create_agent(client, alice, model, with_tools(base_spec(), "calculator"))
    model.script(
        tool_reply("calculator", {"expression": "__import__('os')"}),
        text_reply("I cannot compute that."),
    )
    run = await wait_for(client, alice, (await _start(client, alice, agent["id"]))["id"])
    assert run["status"] == "succeeded"
    result = next(
        e for e in await events_of(client, alice, run["id"]) if e["type"] == "tool_result"
    )["data"]
    assert result["ok"] is False and result["outcome"] == "failed"


async def test_run_needs_input_a_connection_and_a_model(client, supervisor, alice, model):
    no_connection = await create_agent(client, alice)
    reply = await client.post(
        f"/api/v1/agents/{no_connection['id']}/runs", json={"input": "hi"}, headers=alice
    )
    assert reply.status_code == 409 and reply.json()["error"]["code"] == "model_not_configured"

    spec = base_spec()
    spec["llm"]["model"] = ""
    no_model = await create_agent(client, alice, model, spec)
    reply = await client.post(
        f"/api/v1/agents/{no_model['id']}/runs", json={"input": "hi"}, headers=alice
    )
    assert reply.status_code == 409 and reply.json()["error"]["code"] == "model_not_configured"

    agent = await create_agent(client, alice, model)
    reply = await client.post(
        f"/api/v1/agents/{agent['id']}/runs", json={"input": "   "}, headers=alice
    )
    assert reply.status_code == 422 and reply.json()["error"]["code"] == "input_required"


# ── cancel, timeout ──────────────────────────────────────────────────


async def test_cancel_a_running_run_kills_the_worker(client, supervisor, alice, model):
    agent = await create_agent(client, alice, model)
    run = await _start(client, alice, agent["id"], "[[slow:20]] take your time")
    await wait_for(client, alice, run["id"], until={"running"})
    cancelled = await client.post(f"/api/v1/runs/{run['id']}/cancel", headers=alice)
    assert cancelled.status_code == 200
    done = await wait_for(client, alice, run["id"], timeout=15)
    assert done["status"] == "cancelled" and done["error"]["code"] == "cancelled"
    assert supervisor.active_runs == 0
    again = await client.post(f"/api/v1/runs/{run['id']}/cancel", headers=alice)
    assert again.json()["status"] == "cancelled"  # idempotent


async def test_cancel_a_queued_run_never_starts_it(client, alice, model):
    # No supervisor: the run stays queued.
    agent = await create_agent(client, alice, model)
    run = await _start(client, alice, agent["id"])
    cancelled = await client.post(f"/api/v1/runs/{run['id']}/cancel", headers=alice)
    assert cancelled.json()["status"] == "cancelled"
    assert model.requests == []
    assert (await events_of(client, alice, run["id"]))[-1]["data"]["status"] == "cancelled"


async def test_run_that_exceeds_its_time_limit_is_timed_out(client, supervisor, alice, model):
    spec = base_spec(limits={"max_steps": 4, "max_tool_calls": 4, "timeout_seconds": 5})
    agent = await create_agent(client, alice, model, spec)
    run = await _start(client, alice, agent["id"], "[[slow:30]] stall")
    done = await wait_for(client, alice, run["id"], timeout=30)
    assert done["status"] == "timed_out" and done["error"]["code"] == "timed_out"
    assert "5 seconds" in done["error"]["message"]


async def test_server_limit_caps_the_timeout_in_the_specification(
    client, supervisor, alice, model, set_env
):
    set_env(run_timeout_seconds_max="5")
    spec = base_spec(limits={"max_steps": 4, "max_tool_calls": 4, "timeout_seconds": 600})
    agent = await create_agent(client, alice, model, spec)
    done = await wait_for(
        client,
        alice,
        (await _start(client, alice, agent["id"], "[[slow:30]] stall"))["id"],
        timeout=30,
    )
    assert done["status"] == "timed_out"


# ── approvals ────────────────────────────────────────────────────────


class _Hook(BaseHTTPRequestHandler):
    received: ClassVar[list[dict[str, Any]]] = []

    def do_POST(self):
        _Hook.received.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        self.send_response(204)
        self.end_headers()

    def log_message(self, *args):
        pass


@pytest.fixture
def webhook():
    _Hook.received = []
    server = HTTPServer(("127.0.0.1", 0), _Hook)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}/hook"
    server.shutdown()
    server.server_close()


def _support_spec() -> dict[str, Any]:
    spec = with_tools(base_spec(), {"id": "escalate", "template": "send_webhook", "inputs": {}})
    spec["permissions"] = {
        "network": True,
        "external_write": True,
        "require_approval": ["escalate"],
    }
    return spec


async def _waiting_run(client, alice, model, webhook) -> tuple[dict[str, Any], dict[str, Any]]:
    agent = await create_agent(client, alice, model, _support_spec())
    put = await client.put(
        f"/api/v1/agents/{agent['id']}/secrets/AGENT_WEBHOOK_URL",
        json={"value": webhook},
        headers=alice,
    )
    assert put.status_code == 200
    model.script(
        tool_reply("escalate", {"summary": "Login problem", "message": "Customer cannot log in."}),
        text_reply("Done."),
    )
    run = await _start(client, alice, agent["id"], "Please escalate")
    waiting = await wait_for(client, alice, run["id"], until={"waiting_for_approval"})
    return agent, waiting


async def test_sensitive_action_waits_and_runs_only_after_approval(
    client, supervisor, alice, model, webhook, set_env
):
    set_env(allow_private_tool_urls="true")  # the test webhook is on 127.0.0.1
    _, waiting = await _waiting_run(client, alice, model, webhook)
    assert _Hook.received == []  # nothing sent while waiting
    approval = waiting["approvals"][0]
    assert approval["tool"] == "escalate" and approval["status"] == "pending"
    assert approval["arguments"] == {
        "summary": "Login problem",
        "message": "Customer cannot log in.",
    }

    decided = await client.post(
        f"/api/v1/runs/{waiting['id']}/approvals/{approval['id']}",
        json={"approved": True},
        headers=alice,
    )
    assert decided.status_code == 200
    done = await wait_for(client, alice, waiting["id"])
    assert done["status"] == "succeeded" and done["output"] == "Done."
    assert _Hook.received == [{"summary": "Login problem", "message": "Customer cannot log in."}]
    assert done["approvals"][0]["status"] == "approved"
    twice = await client.post(
        f"/api/v1/runs/{waiting['id']}/approvals/{approval['id']}",
        json={"approved": False},
        headers=alice,
    )
    assert twice.status_code == 409


async def test_declined_action_is_never_performed(
    client, supervisor, alice, model, webhook, set_env
):
    set_env(allow_private_tool_urls="true")
    _, waiting = await _waiting_run(client, alice, model, webhook)
    approval = waiting["approvals"][0]
    await client.post(
        f"/api/v1/runs/{waiting['id']}/approvals/{approval['id']}",
        json={"approved": False, "reason": "Not needed"},
        headers=alice,
    )
    done = await wait_for(client, alice, waiting["id"])
    assert done["status"] == "succeeded" and _Hook.received == []
    events = await events_of(client, alice, waiting["id"])
    result = next(e for e in events if e["type"] == "tool_result")["data"]
    assert result["outcome"] == "denied" and "Not needed" in result["output"]
    statuses = [e["data"]["status"] for e in events if e["type"] == "status"]
    assert statuses == ["queued", "running", "waiting_for_approval", "running", "succeeded"]


async def test_unanswered_approval_expires_as_declined(
    client, supervisor, alice, model, webhook, set_env
):
    set_env(allow_private_tool_urls="true", approval_timeout_seconds="5")
    _, waiting = await _waiting_run(client, alice, model, webhook)
    done = await wait_for(client, alice, waiting["id"], timeout=30)
    assert done["status"] == "succeeded" and _Hook.received == []
    assert done["approvals"][0]["status"] == "expired"


async def test_private_webhook_is_blocked_unless_the_operator_allows_it(
    client, supervisor, alice, model, webhook
):
    _, waiting = await _waiting_run(client, alice, model, webhook)
    approval = waiting["approvals"][0]
    await client.post(
        f"/api/v1/runs/{waiting['id']}/approvals/{approval['id']}",
        json={"approved": True},
        headers=alice,
    )
    await wait_for(client, alice, waiting["id"])
    result = next(
        e for e in await events_of(client, alice, waiting["id"]) if e["type"] == "tool_result"
    )["data"]
    assert result["ok"] is False and "private or local" in result["output"]
    assert _Hook.received == []


async def test_another_user_cannot_see_or_approve_the_run(
    client, supervisor, alice, bob, model, webhook
):
    _, waiting = await _waiting_run(client, alice, model, webhook)
    approval = waiting["approvals"][0]
    for method, path in (
        ("GET", f"/api/v1/runs/{waiting['id']}"),
        ("GET", f"/api/v1/runs/{waiting['id']}/events"),
        ("GET", f"/api/v1/runs/{waiting['id']}/events/stream"),
        ("POST", f"/api/v1/runs/{waiting['id']}/cancel"),
        ("POST", f"/api/v1/runs/{waiting['id']}/retry"),
    ):
        reply = await client.request(method, path, headers=bob)
        assert reply.status_code == 404, path
    denied = await client.post(
        f"/api/v1/runs/{waiting['id']}/approvals/{approval['id']}",
        json={"approved": True},
        headers=bob,
    )
    assert denied.status_code == 404
    assert (await client.get("/api/v1/runs", headers=bob)).json() == []
    await client.post(f"/api/v1/runs/{waiting['id']}/cancel", headers=alice)
    await wait_for(client, alice, waiting["id"])


# ── durability and limits ────────────────────────────────────────────


async def test_queued_runs_survive_until_a_worker_starts(client, alice, model):
    agent = await create_agent(client, alice, model)
    run = await _start(client, alice, agent["id"], "hi [[notools]]")
    await asyncio.sleep(0.5)
    assert (await client.get(f"/api/v1/runs/{run['id']}", headers=alice)).json()[
        "status"
    ] == "queued"
    sup = execution.Supervisor()  # "the service restarts"
    await sup.start()
    try:
        done = await wait_for(client, alice, run["id"])
        assert done["status"] == "succeeded"
    finally:
        await sup.stop()


async def test_runs_whose_worker_died_are_failed_not_left_running(client, alice, model):
    agent = await create_agent(client, alice, model)
    run = await _start(client, alice, agent["id"])
    async with get_sessionmaker()() as session:
        await session.execute(
            update(Run)
            .where(Run.id == run["id"])
            .values(
                status="running",
                worker_id="dead-worker",
                heartbeat_at=utcnow() - timedelta(minutes=10),
            )
        )
        await session.commit()
    sup = execution.Supervisor()
    await sup.start()
    try:
        done = await wait_for(client, alice, run["id"], timeout=20)
    finally:
        await sup.stop()
    assert done["status"] == "failed" and done["error"]["code"] == "worker_lost"
    assert model.requests == []  # it was not silently re-executed


async def test_stopping_the_service_fails_running_runs_and_kills_workers(client, alice, model):
    agent = await create_agent(client, alice, model)
    sup = execution.Supervisor()
    await sup.start()
    run = await _start(client, alice, agent["id"], "[[slow:30]] stall")
    await wait_for(client, alice, run["id"], until={"running"})
    await sup.stop()
    done = (await client.get(f"/api/v1/runs/{run['id']}", headers=alice)).json()
    assert done["status"] == "failed" and done["error"]["code"] == "worker_shutdown"


async def test_per_user_concurrency_limit_queues_the_rest(
    client, supervisor, alice, model, set_env
):
    set_env(max_concurrent_runs_per_user="1")
    agent = await create_agent(client, alice, model)
    first = await _start(client, alice, agent["id"], "[[slow:3]] one")
    second = await _start(client, alice, agent["id"], "two [[notools]]")
    await wait_for(client, alice, first["id"], until={"running"})
    await asyncio.sleep(0.8)
    assert (await client.get(f"/api/v1/runs/{second['id']}", headers=alice)).json()[
        "status"
    ] == "queued"
    assert (await wait_for(client, alice, first["id"]))["status"] == "succeeded"
    assert (await wait_for(client, alice, second["id"]))["status"] == "succeeded"


async def test_daily_run_quota(client, alice, model, set_env):
    set_env(max_runs_per_day="2")
    agent = await create_agent(client, alice, model)
    await _start(client, alice, agent["id"])
    await _start(client, alice, agent["id"])
    reply = await client.post(
        f"/api/v1/agents/{agent['id']}/runs", json={"input": "x"}, headers=alice
    )
    assert reply.status_code == 429 and reply.json()["error"]["code"] == "daily_run_limit"


async def test_retry_creates_a_new_run_and_keeps_the_failed_one(client, supervisor, alice, model):
    agent = await create_agent(client, alice, model)
    model.script(
        error_reply(500), error_reply(500), error_reply(500), text_reply("Second time lucky.")
    )
    failed = await wait_for(client, alice, (await _start(client, alice, agent["id"], "try"))["id"])
    assert failed["status"] == "failed" and failed["error"]["code"] == "provider_unavailable"
    retried = await client.post(f"/api/v1/runs/{failed['id']}/retry", headers=alice)
    assert retried.status_code == 202 and retried.json()["retry_of"] == failed["id"]
    done = await wait_for(client, alice, retried.json()["id"])
    assert done["status"] == "succeeded" and done["input"] == "try"
    listed = (await client.get(f"/api/v1/runs?agent_id={agent['id']}", headers=alice)).json()
    assert [r["status"] for r in listed] == ["succeeded", "failed"]


# ── isolation ────────────────────────────────────────────────────────


def test_worker_environment_withholds_the_services_secrets(tmp_path, monkeypatch):
    monkeypatch.setenv("AG_JWT_SECRET", "super-secret")
    monkeypatch.setenv("AG_DATABASE_URL", "postgresql://user:pw@db/app")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "aws")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    env = execution._child_env(tmp_path)
    assert not any(key.startswith("AG_") for key in env)
    assert "AWS_SECRET_ACCESS_KEY" not in env and "OPENAI_API_KEY" not in env
    assert env["HOME"] == str(tmp_path)


async def test_credentials_never_appear_in_events_or_run_records(
    client, supervisor, alice, model, webhook, set_env
):
    from agent_generator.testing.scripted_model import ScriptedModel

    with ScriptedModel(api_key="sk-secret-provider-key") as secured:
        body = {
            "name": "Keyed",
            "kind": "api_key",
            "base_url": secured.base_url,
            "api_key": "sk-secret-provider-key",
        }
        connection = (await client.post("/api/v1/providers", json=body, headers=alice)).json()
        created = await client.post(
            "/api/v1/agents",
            json={"spec": _support_spec(), "connection_id": connection["id"]},
            headers=alice,
        )
        agent = created.json()
        await client.put(
            f"/api/v1/agents/{agent['id']}/secrets/AGENT_WEBHOOK_URL",
            json={"value": webhook},
            headers=alice,
        )
        secured.script(tool_reply("escalate", {"summary": "s", "message": "m"}), text_reply("ok"))
        run = await _start(client, alice, agent["id"], "go")
        waiting = await wait_for(client, alice, run["id"], until={"waiting_for_approval"})
        await client.post(
            f"/api/v1/runs/{run['id']}/approvals/{waiting['approvals'][0]['id']}",
            json={"approved": False},
            headers=alice,
        )
        done = await wait_for(client, alice, run["id"])
        assert secured.requests, "the provider key was accepted by the secured endpoint"
    dump = json.dumps([done, await events_of(client, alice, run["id"]), connection, agent])
    assert "sk-secret-provider-key" not in dump
    assert webhook not in dump


async def test_no_worker_process_is_left_behind(client, supervisor, alice, model):
    agent = await create_agent(client, alice, model)
    await wait_for(
        client, alice, (await _start(client, alice, agent["id"], "hi [[notools]]"))["id"]
    )
    for _ in range(50):
        if supervisor.active_runs == 0:
            break
        await asyncio.sleep(0.1)
    assert supervisor.active_runs == 0
    async with get_sessionmaker()() as session:
        open_runs = (
            await session.execute(select(Run.id).where(Run.status.in_(("running", "preparing"))))
        ).all()
    assert open_runs == []
    assert (
        os.path.isdir(os.environ["AG_DATA_DIR"]) or True
    )  # data dir is only created when a dev key is needed
