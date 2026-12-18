"""Studio's side of consent: ``GET /api/v1/drafts/{id}`` and ``POST …/approve``.

Drafts are made through the tool adapter (no MCP SDK needed) or the drafts service.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from agent_generator.application.runtime_planning import PlanOutcome
from agent_generator.domain.project_spec import ProjectSpec
from sqlalchemy import func, select, update

from app.db.base import utcnow
from app.db.models.consent import AgentDraft, DraftApproval, IdempotencyRecord
from app.db.models.user import User
from app.db.session import get_sessionmaker
from app.mcp import tools
from app.mcp.principal import M1_SCOPES, Principal
from app.services import drafts, idempotency

from .conftest import base_spec, with_tools

GOAL = "Answer questions about our travel policy documents"


async def plan(uid: str, **arguments: Any) -> dict[str, Any]:
    principal = Principal(user_id=uid, client_id="test", scopes=M1_SCOPES, via="in-process")
    outcome = await tools.invoke(
        "agent_plan", {"goal": GOAL, "planner": "rules", **arguments}, principal, "req-1"
    )
    assert outcome.ok, outcome.text
    return outcome.structured


async def draft_from_spec(uid: str, spec: dict[str, Any]) -> AgentDraft:
    async with get_sessionmaker()() as session:
        user = await session.get(User, uid)
        outcome = PlanOutcome(spec=ProjectSpec.model_validate(spec), planner="rules", detail="test")
        draft = await drafts.create_draft(session, user, outcome, connection_id=None, source="test")
        await session.commit()
        return draft


async def count(model: Any) -> int:
    async with get_sessionmaker()() as session:
        return int((await session.execute(select(func.count()).select_from(model))).scalar_one())


async def test_review_shows_the_exact_draft(client, make_user):
    uid, headers = await make_user("alice")
    draft = await plan(uid)
    reply = await client.get(f"/api/v1/drafts/{draft['draft_id']}", headers=headers)
    assert reply.status_code == 200
    review = reply.json()
    assert review["spec_hash"] == draft["spec_hash"] and review["state"] == "awaiting_review"
    assert review["expired"] is False and review["approved_at"] is None
    assert review["name"] == review["spec"]["name"]
    assert [t["id"] for t in review["tasks"]] == [t["id"] for t in review["spec"]["tasks"]]
    assert review["tools"] and all("network" in t and "writes" in t for t in review["tools"])
    assert review["planner"] == "rules" and review["source"] == "mcp"
    assert review["permissions"]["knowledge"] is True


async def test_approval_is_single_use_bound_and_expiring(client, make_user):
    uid, headers = await make_user("alice")
    draft = await plan(uid)
    url = f"/api/v1/drafts/{draft['draft_id']}/approve"
    reply = await client.post(url, json={"spec_hash": draft["spec_hash"]}, headers=headers)
    assert reply.status_code == 200
    body = reply.json()
    assert body["approval_ref"].startswith("apr_") and body["operation"] == "agent_create"
    async with get_sessionmaker()() as session:
        stored = (await session.execute(select(DraftApproval))).scalar_one()
        # Only a hash of the reference is stored.
        assert (
            stored.ref_hash != body["approval_ref"] and body["approval_ref"] not in stored.ref_hash
        )
        assert stored.ref_hash == drafts.ref_hash(body["approval_ref"])
        assert stored.owner_id == uid and stored.spec_hash == draft["spec_hash"]
        assert stored.policy_version == drafts.POLICY_VERSION and stored.approved_via == "studio"
        assert stored.expires_at <= utcnow() + timedelta(minutes=10, seconds=5)
    review = (await client.get(f"/api/v1/drafts/{draft['draft_id']}", headers=headers)).json()
    assert review["state"] == "approved" and review["approved_at"]


async def test_approval_needs_a_signed_in_person(client, make_user):
    uid, _ = await make_user("alice")
    draft = await plan(uid)
    reply = await client.post(
        f"/api/v1/drafts/{draft['draft_id']}/approve", json={"spec_hash": draft["spec_hash"]}
    )
    assert reply.status_code == 401


async def test_a_draft_with_problems_cannot_be_approved(client, make_user):
    uid, headers = await make_user("alice")
    spec = with_tools(base_spec(), "web_search")  # network tool without network permission
    draft = await draft_from_spec(uid, spec)
    review = (await client.get(f"/api/v1/drafts/{draft.id}", headers=headers)).json()
    assert review["errors"] and review["runnable"] is False
    reply = await client.post(
        f"/api/v1/drafts/{draft.id}/approve", json={"spec_hash": draft.spec_hash}, headers=headers
    )
    assert reply.status_code == 422 and reply.json()["error"]["code"] == "draft_not_creatable"


async def test_credential_looking_values_are_redacted(client, make_user):
    uid, headers = await make_user("alice")
    spec = base_spec(metadata={"api_token": "tok-should-not-show", "team": "ops"})
    draft = await draft_from_spec(uid, spec)
    review = (await client.get(f"/api/v1/drafts/{draft.id}", headers=headers)).json()
    assert review["spec"]["metadata"] == {"api_token": "[redacted]", "team": "ops"}
    assert review["redacted_fields"] == ["metadata.api_token"]
    assert "tok-should-not-show" not in str(review)


def test_redaction_walks_nested_values():
    data = {
        "a": [{"password": "p", "keep": 1}],
        "Authorization": "Bearer x",
        "n": {"api-key": "k", "clientSecret": "s", "max_tokens": 256, "tokenizer": "bpe"},
    }
    redacted, paths = drafts.redact_spec(data)
    assert redacted == {
        "a": [{"password": "[redacted]", "keep": 1}],
        "Authorization": "[redacted]",
        "n": {
            "api-key": "[redacted]",
            "clientSecret": "[redacted]",
            "max_tokens": 256,
            "tokenizer": "bpe",
        },
    }
    assert paths == ["a[0].password", "Authorization", "n.api-key", "n.clientSecret"]


async def test_expired_drafts_and_records_are_cleaned_up(client, make_user, monkeypatch):
    uid, _ = await make_user("alice")
    old = await plan(uid)
    async with get_sessionmaker()() as session:
        await session.execute(update(AgentDraft).values(expires_at=utcnow() - timedelta(seconds=1)))
        idempotency.remember(
            session,
            owner_id=uid,
            operation="agent_create",
            key="stale-key-0001",
            payload_hash="sha256:x",
            response={},
            resource_id=None,
        )
        await session.flush()
        await session.execute(
            update(IdempotencyRecord).values(expires_at=utcnow() - timedelta(seconds=1))
        )
        await session.commit()
    new = await plan(uid)  # planning purges this person's expired drafts
    async with get_sessionmaker()() as session:
        ids = set((await session.execute(select(AgentDraft.id))).scalars().all())
        assert ids == {new["draft_id"]} and old["draft_id"] not in ids
        await drafts.cleanup(session)
        await session.commit()
    assert await count(IdempotencyRecord) == 0

    monkeypatch.setattr(drafts, "MAX_OPEN_DRAFTS", 2)
    await plan(uid)
    principal = Principal(user_id=uid, client_id="test", scopes=M1_SCOPES, via="in-process")
    limited = await tools.invoke("agent_plan", {"goal": GOAL, "planner": "rules"}, principal, "r")
    assert limited.structured["error"]["code"] == "draft_limit_reached"


async def test_deleting_the_account_removes_its_drafts_and_approvals(client, make_user):
    uid, headers = await make_user("alice")
    bob, _ = await make_user("bob")
    draft = await plan(uid)
    await plan(bob)
    url = f"/api/v1/drafts/{draft['draft_id']}/approve"
    approved = await client.post(url, json={"spec_hash": draft["spec_hash"]}, headers=headers)
    assert approved.status_code == 200
    gone = await client.delete("/api/v1/account?confirm=delete", headers=headers)
    assert gone.status_code == 204
    assert await count(DraftApproval) == 0
    assert await count(AgentDraft) == 1  # bob's draft stays
