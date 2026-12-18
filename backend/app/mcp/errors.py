"""Tool errors: a stable code, a safe message, the request id and whether to retry.

Service failures arrive as :class:`app.errors.ApiError` (whose messages are safe to
show the account owner in Studio). Model-provider and planner-output failures can
quote the provider's response, so the adapter replaces those messages with fixed text
(:data:`SAFE_MESSAGES`): a tool result goes to an external assistant. Anything
unexpected becomes ``internal_error`` with a generic message; the exception is logged
server-side, never returned. No stack traces, tokens, private endpoints or raw
provider responses reach a tool result.
"""

from __future__ import annotations

from typing import Any

from app.errors import ApiError

#: Codes a client may retry unchanged after a pause.
RETRYABLE_CODES = frozenset(
    {
        "rate_limited",
        "busy",
        "timeout",
        "provider_rate_limited",
        "provider_unavailable",
        "provider_unreachable",
        "provider_timeout",
        "planner_invalid_output",
    }
)

#: Fixed messages for codes whose service message may quote a provider's response.
SAFE_MESSAGES: dict[str, str] = {
    "provider_auth_failed": "The model provider rejected the credentials of this connection. "
    "Update the connection in Studio.",
    "model_not_found": "The chosen model was not found at this provider. Pick a model from "
    "agent_list_models.",
    "provider_rate_limited": "The model provider is rate limiting requests. Try again shortly.",
    "provider_unavailable": "The model provider failed. Try again later.",
    "provider_unreachable": "The model provider could not be reached.",
    "provider_timeout": "The model provider did not answer in time.",
    "provider_bad_request": "The model provider rejected the request. Check the connection and "
    "model in Studio.",
    "provider_bad_response": "The model provider returned an unusable response.",
    "tools_unsupported": "The chosen model does not support tool calling.",
    "planner_invalid_output": "The model did not return a usable agent design. Try again, "
    "rephrase the goal, or use planner 'rules'.",
}

#: What the caller can do next, for codes where it is not obvious from the message.
NEXT_STEPS: dict[str, str] = {
    "approval_not_found": "Ask the person to open review_url in Studio and approve the draft.",
    "approval_used": "Ask the person to approve the draft again in Studio.",
    "approval_expired": "Ask the person to approve the draft again in Studio.",
    "draft_expired": "Call agent_plan again.",
    "draft_not_found": "Call agent_plan to create a new draft.",
    "spec_hash_mismatch": "Call agent_validate and use the spec_hash it returns.",
    "idempotency_conflict": "Use a new idempotency_key for a different request.",
    "model_required": "Call agent_list_models and pass connection_id and model.",
    "insufficient_scope": "Reconnect with the scope this tool needs.",
}


class ToolFailure(Exception):
    def __init__(
        self,
        code: str,
        message: str,
        *,
        status: int = 400,
        retryable: bool | None = None,
        details: Any = None,  # noqa: ANN401 — JSON
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.retryable = code in RETRYABLE_CODES if retryable is None else retryable
        self.details = details

    @classmethod
    def from_api_error(cls, exc: ApiError) -> ToolFailure:
        return cls(exc.code, SAFE_MESSAGES.get(exc.code, exc.message), status=exc.status_code)

    def payload(self, request_id: str) -> dict[str, Any]:
        error: dict[str, Any] = {
            "code": self.code,
            "message": self.message,
            "request_id": request_id,
            "retryable": self.retryable,
        }
        if self.code in NEXT_STEPS:
            error["next_step"] = NEXT_STEPS[self.code]
        if self.details is not None:
            error["details"] = self.details
        return {"error": error}

    def text(self, request_id: str) -> str:
        hint = f" Next: {NEXT_STEPS[self.code]}" if self.code in NEXT_STEPS else ""
        retry = " (retryable)" if self.retryable else ""
        return f"Error {self.code}{retry}: {self.message}{hint} [request {request_id}]"[:2000]


def internal_error() -> ToolFailure:
    return ToolFailure(
        "internal_error",
        "Something went wrong on the server. Please try again.",
        status=500,
        retryable=False,
    )
