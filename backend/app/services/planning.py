"""Draft a specification from a plain-language request — shared by REST and MCP.

``POST /api/v1/agents/plan`` and the MCP ``agent_plan`` tool both call :func:`plan`,
so they share the planners, the per-user rate limit and the error mapping. A model
failure is an error; it is never silently replaced by the keyword planner.
"""

from __future__ import annotations

import asyncio
from typing import Literal

from agent_generator.application.runtime_planning import (
    PlanningError,
    PlanOutcome,
    plan_with_model,
    plan_with_rules,
)
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.user import User
from app.errors import ApiError
from app.security.ratelimit import limiter
from app.services import analytics, model_gateway
from app.settings import get_settings

PlannerChoice = Literal["auto", "model", "rules"]

#: Planner error codes that mean the model provider failed (HTTP 502), as opposed to
#: a problem with the request or the model's output (HTTP 422).
PROVIDER_ERROR_CODES = frozenset(
    {
        "provider_auth_failed",
        "model_not_found",
        "provider_rate_limited",
        "provider_unavailable",
        "provider_unreachable",
        "provider_timeout",
        "provider_bad_request",
        "provider_bad_response",
        "tools_unsupported",
    }
)
#: Provider failures that may succeed when tried again later.
RETRYABLE_ERROR_CODES = frozenset(
    {"provider_rate_limited", "provider_unavailable", "provider_unreachable", "provider_timeout"}
)


def uses_model(planner: PlannerChoice, connection_id: str | None, model: str | None) -> bool:
    return planner == "model" or (planner == "auto" and bool(connection_id and model))


async def plan(
    session: AsyncSession,
    user: User,
    *,
    prompt: str,
    planner: PlannerChoice = "auto",
    connection_id: str | None = None,
    model: str | None = None,
) -> PlanOutcome:
    """Plan a specification for ``user``. Nothing is saved here.

    Raises :class:`ApiError`: 429 over the planning rate limit, 422 for a missing model
    or unusable output, 502 when the model provider fails.
    """
    settings = get_settings()
    limiter.check(f"plan:{user.id}", settings.rate_limit_plan_per_minute)
    try:
        if uses_model(planner, connection_id, model):
            if not (connection_id and model):
                raise ApiError(
                    422,
                    "model_required",
                    "Choose a model connection and a model to design with a model.",
                )
            connection = await model_gateway.resolve_connection(session, user.id, connection_id)
            client = connection.client(model)
            outcome = await asyncio.to_thread(plan_with_model, prompt, client, model=model)
        else:
            outcome = await asyncio.to_thread(plan_with_rules, prompt, model=model or "")
            if planner == "auto":
                outcome.detail = (
                    "No model was selected, so this draft was made from keywords in your "
                    "description. Choose a model to have it designed by a model."
                )
    except PlanningError as exc:
        status = 502 if exc.code in PROVIDER_ERROR_CODES else 422
        raise ApiError(status, exc.code, exc.message) from exc
    analytics.record(session, "agent_planned", user.id, {"planner": outcome.planner})
    return outcome
