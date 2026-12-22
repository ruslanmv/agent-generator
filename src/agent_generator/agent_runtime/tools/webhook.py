"""Outbound webhook: the one tool that changes something outside the agent.

Safety properties, all enforced in code:

* A human must approve every call (``requires_approval`` cannot be switched off).
* The destination is taken from configuration (an environment variable the owner sets), never
  from model output, so a prompt-injected model cannot send data to an address of its choice.
* The specification must grant both ``permissions.network`` and
  ``permissions.external_write``.
"""

from __future__ import annotations

import json
import re
import socket
import urllib.error
import urllib.request
from typing import Any

from .base import ToolContext, ToolDefinition, ToolError, ToolResult
from .web import check_url

DEFAULT_URL_ENV = "AGENT_WEBHOOK_URL"
_ENV_NAME_RE = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")
_MAX_PAYLOAD = 32_000


def webhook_env_name(inputs: Any) -> str:
    """Name of the environment variable holding the destination URL."""
    name = str((inputs or {}).get("url_env") or DEFAULT_URL_ENV).strip()
    if not _ENV_NAME_RE.match(name):
        raise ToolError(
            "The webhook tool is misconfigured: 'url_env' is not a valid variable name."
        )
    return name


def _send(arguments: dict[str, Any], context: ToolContext) -> ToolResult:
    env_name = webhook_env_name(context.inputs)
    url = str(context.env.get(env_name) or "").strip()
    if not url:
        raise ToolError(
            f"No destination is configured. The agent's owner must set the secret {env_name} "
            "to the webhook URL."
        )
    safe_url = check_url(url, context.env)
    body = json.dumps(
        {"summary": str(arguments["summary"]), "message": str(arguments["message"])},
        ensure_ascii=False,
    ).encode("utf-8")
    if len(body) > _MAX_PAYLOAD:
        raise ToolError("The message is too large to send.")
    request = urllib.request.Request(
        safe_url,
        data=body,
        headers={"Content-Type": "application/json", "User-Agent": "agent-runtime/1.0 (webhook)"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=15) as response:  # noqa: S310 - checked above
            status = response.status
    except urllib.error.HTTPError as exc:
        raise ToolError(
            f"The destination answered HTTP {exc.code}; the message was not accepted."
        ) from exc
    except (urllib.error.URLError, socket.timeout, TimeoutError, OSError) as exc:
        raise ToolError(
            f"The message could not be delivered: {getattr(exc, 'reason', exc)}"
        ) from exc
    return ToolResult(content=f"Delivered. The destination answered HTTP {status}.")


SEND_WEBHOOK = ToolDefinition(
    name="send_webhook",
    title="Send to webhook",
    description=(
        "Send a message to the external system the owner configured (for example a help-desk "
        "or chat webhook). A person must approve each send. Use only when the user asked for "
        "the message to be sent or escalated."
    ),
    parameters={
        "type": "object",
        "properties": {
            "summary": {
                "type": "string",
                "description": "One-line description of what is being sent and why.",
                "maxLength": 300,
            },
            "message": {
                "type": "string",
                "description": "The full message body to deliver.",
                "maxLength": 8000,
            },
        },
        "required": ["summary", "message"],
        "additionalProperties": False,
    },
    returns="Whether the destination accepted the message.",
    handler=_send,
    network=True,
    writes=True,
    requires_approval=True,
    credentials=(DEFAULT_URL_ENV,),
    restrictions=(
        "Always requires human approval. Destination comes from configuration, never from "
        "the model. POST of a JSON body only."
    ),
)

__all__ = ["DEFAULT_URL_ENV", "SEND_WEBHOOK", "webhook_env_name"]
