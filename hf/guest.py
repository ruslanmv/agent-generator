"""Public, stateless agent generation for the Hugging Face preview.

No authentication tokens, account creation, database access, model calls,
network tools, uploads, publishing or server-side agent execution. The guest
can download the real validated project and run it on their own machine.
"""
from __future__ import annotations

import asyncio
import io
import json
import time
import zipfile
from collections import deque

from fastapi import Request
from fastapi.responses import JSONResponse, Response

from agent_generator.application.runtime_planning import plan_with_rules
from agent_generator.application.runtime_project import build_runtime_project, spec_hash
from agent_generator.starter_templates import STARTER_TEMPLATES, instantiate
from app.settings import get_settings

MAX_BODY = 8192
MAX_PROMPT = 1500
MAX_REQUESTS_PER_MINUTE = 30
_attempts: deque[float] = deque()
_busy = asyncio.Lock()


def guest_headers() -> dict[str, str]:
    return {
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
    }


def guest_error(message: str, status: int) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status, headers=guest_headers())


async def _read_body(request: Request) -> dict:
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_BODY:
            raise ValueError("Request too large")
        data.extend(chunk)
    value = json.loads(data)
    if not isinstance(value, dict) or set(value) != {"template", "prompt"}:
        raise ValueError("Invalid request")
    return value


def _generate(template: str, prompt: str) -> tuple[bytes, str]:
    if template:
        spec = instantiate(template, model="")
    else:
        outcome = plan_with_rules(prompt)
        if not outcome.runnable:
            raise ValueError("Invalid agent")
        spec = outcome.spec
    bundle = build_runtime_project(spec)
    if not bundle.valid:
        raise ValueError("Validation failed")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for file in sorted(bundle.files, key=lambda item: item.path):
            entry = zipfile.ZipInfo("agent-project/" + file.path, (1980, 1, 1, 0, 0, 0))
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o644 << 16
            archive.writestr(entry, file.content)
    return buffer.getvalue(), spec_hash(spec)


async def guest_generate(request: Request) -> Response:
    # Only the public Space origin may submit from a browser. No cookies,
    # bearer tokens, account privileges or operator credentials are consumed.
    if request.headers.get("origin", "").rstrip("/") != get_settings().public_url.rstrip("/"):
        return guest_error("Request origin not allowed.", 403)
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        return guest_error("Use JSON.", 415)
    now = time.monotonic()
    while _attempts and now - _attempts[0] >= 60:
        _attempts.popleft()
    if len(_attempts) >= MAX_REQUESTS_PER_MINUTE or _busy.locked():
        return guest_error("Guest generator is busy. Please try again shortly.", 429)
    _attempts.append(now)
    async with _busy:
        try:
            body = await asyncio.wait_for(_read_body(request), timeout=5)
            template, prompt = body["template"], body["prompt"]
            if not isinstance(template, str) or not isinstance(prompt, str):
                raise ValueError("Invalid input")
            if template not in STARTER_TEMPLATES and template != "":
                raise ValueError("Unknown template")
            if len(prompt) > MAX_PROMPT or (not template and not prompt.strip()):
                raise ValueError("Invalid prompt")
        except (ValueError, UnicodeError, TimeoutError):
            return guest_error("Choose a template or describe an agent in 1–1500 characters.", 400)
        try:
            data, digest = await asyncio.to_thread(_generate, template, prompt.strip())
        except Exception:
            # Do not expose exception details or user prompt in logs or responses.
            return guest_error("Could not generate a validated project. Try a different description.", 422)
    return Response(
        data,
        media_type="application/zip",
        headers={**guest_headers(), "Content-Disposition": 'attachment; filename="agent-project.zip"',
                 "X-Agent-Spec-Hash": digest},
    )
