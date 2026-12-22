"""OpenAI-compatible chat client (standard library only).

Talks to any endpoint that implements ``POST {base_url}/chat/completions``: OpenAI, a local
Ollama daemon (``http://localhost:11434/v1``), an OllaBridge gateway, vLLM, LM Studio, …

Design rules
------------
* **No silent fallbacks.** A failed call raises :class:`LLMError` with a stable ``code`` the
  caller can show to a person. The client never substitutes a different model or an empty
  string for a failed call.
* **Real usage only.** Token counts come from the provider's ``usage`` block. When a provider
  does not report usage, ``Usage.measured`` is ``False`` and the counts stay at zero — they
  are never estimated and presented as measured.
* **Bounded retries** for transient failures only (rate limit, 5xx, connection errors).
"""

from __future__ import annotations

import json
import socket
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Callable, Iterator

#: Stable error codes. Callers map them to user-facing guidance.
ERROR_AUTH = "provider_auth_failed"
ERROR_MODEL_NOT_FOUND = "model_not_found"
ERROR_RATE_LIMITED = "provider_rate_limited"
ERROR_UNAVAILABLE = "provider_unavailable"
ERROR_UNREACHABLE = "provider_unreachable"
ERROR_TIMEOUT = "provider_timeout"
ERROR_BAD_REQUEST = "provider_bad_request"
ERROR_TOOLS_UNSUPPORTED = "tools_unsupported"
ERROR_BAD_RESPONSE = "provider_bad_response"

_RETRYABLE = {ERROR_RATE_LIMITED, ERROR_UNAVAILABLE, ERROR_UNREACHABLE, ERROR_TIMEOUT}


class LLMError(Exception):
    """A model call failed. ``code`` is stable; ``message`` is safe to show to the user."""

    def __init__(self, code: str, message: str, *, status: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status

    @property
    def retryable(self) -> bool:
        return self.code in _RETRYABLE


@dataclass
class Usage:
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
    model_calls: int = 0
    #: True only when every counted call reported usage.
    measured: bool = True

    def add(self, other: "Usage") -> None:
        self.prompt_tokens += other.prompt_tokens
        self.completion_tokens += other.completion_tokens
        self.total_tokens += other.total_tokens
        self.model_calls += other.model_calls
        self.measured = self.measured and other.measured

    def as_dict(self) -> dict[str, Any]:
        return {
            "prompt_tokens": self.prompt_tokens,
            "completion_tokens": self.completion_tokens,
            "total_tokens": self.total_tokens,
            "model_calls": self.model_calls,
            "measured": self.measured,
        }


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: dict[str, Any]
    #: Raw argument text when the model produced invalid JSON (``arguments`` is then empty).
    raw_arguments: str = ""
    parse_error: str = ""


@dataclass
class ChatResult:
    content: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    usage: Usage = field(default_factory=Usage)
    finish_reason: str = ""
    model: str = ""


def normalize_base_url(base_url: str) -> str:
    """Accept ``https://host``, ``https://host/`` or ``https://host/v1`` alike."""
    base = (base_url or "").strip().rstrip("/")
    if not base:
        raise LLMError(ERROR_BAD_REQUEST, "No model endpoint is configured.")
    if not base.lower().startswith(("http://", "https://")):
        raise LLMError(ERROR_BAD_REQUEST, f"Model endpoint must be an http(s) URL, got {base!r}.")
    if not base.endswith("/v1"):
        base += "/v1"
    return base


def _error_from_http(status: int, body: str, model: str) -> LLMError:
    detail = _extract_error_message(body)
    lowered = detail.lower()
    if status in (401, 403):
        return LLMError(
            ERROR_AUTH,
            "The model provider rejected the credentials. Check the API key or token.",
            status=status,
        )
    if status == 404:
        return LLMError(
            ERROR_MODEL_NOT_FOUND,
            f"The model '{model}' was not found at this provider. {detail}".strip(),
            status=status,
        )
    if status == 429:
        return LLMError(
            ERROR_RATE_LIMITED,
            "The model provider is rate limiting requests. Try again shortly.",
            status=status,
        )
    if status >= 500:
        return LLMError(
            ERROR_UNAVAILABLE,
            f"The model provider failed (HTTP {status}). {detail}".strip(),
            status=status,
        )
    if "does not support tools" in lowered or (
        "tool" in lowered and ("not supported" in lowered or "unsupported" in lowered)
    ):
        return LLMError(
            ERROR_TOOLS_UNSUPPORTED,
            f"The model '{model}' does not support tool calling.",
            status=status,
        )
    if "not found" in lowered and "model" in lowered:
        return LLMError(
            ERROR_MODEL_NOT_FOUND,
            f"The model '{model}' was not found at this provider. {detail}".strip(),
            status=status,
        )
    return LLMError(
        ERROR_BAD_REQUEST,
        f"The model provider rejected the request (HTTP {status}). {detail}".strip(),
        status=status,
    )


def _extract_error_message(body: str) -> str:
    text = (body or "").strip()
    if not text:
        return ""
    try:
        data = json.loads(text)
    except ValueError:
        return text[:300]
    if isinstance(data, dict):
        err = data.get("error", data.get("detail", data))
        if isinstance(err, dict):
            msg = err.get("message") or err.get("error") or err.get("detail")
            if isinstance(msg, str):
                return msg[:300]
            return json.dumps(err)[:300]
        if isinstance(err, str):
            return err[:300]
    return text[:300]


class ChatClient:
    """Minimal, dependable chat-completions client."""

    def __init__(
        self,
        base_url: str,
        model: str,
        api_key: str | None = None,
        *,
        timeout: float = 120.0,
        max_retries: int = 2,
        retry_backoff: float = 1.5,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        self.base_url = normalize_base_url(base_url)
        self.model = model
        self._api_key = api_key or None
        self.timeout = timeout
        self.max_retries = max(0, max_retries)
        self.retry_backoff = retry_backoff
        self._extra_headers = dict(extra_headers or {})
        self._send_stream_options = True

    # ── HTTP plumbing ────────────────────────────────────────────────
    def _headers(self) -> dict[str, str]:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "User-Agent": "agent-runtime/1.0",
        }
        if self._api_key:
            headers["Authorization"] = "Bearer " + self._api_key
        headers.update(self._extra_headers)
        return headers

    def _open(self, path: str, payload: dict[str, Any] | None) -> Any:
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        request = urllib.request.Request(
            self.base_url + path,
            data=data,
            headers=self._headers(),
            method="POST" if payload is not None else "GET",
        )
        try:
            return urllib.request.urlopen(
                request, timeout=self.timeout
            )  # noqa: S310 - http(s) only
        except urllib.error.HTTPError as exc:
            body = ""
            try:
                body = exc.read().decode("utf-8", errors="replace")
            except Exception:  # noqa: BLE001 - best effort body read
                pass
            raise _error_from_http(exc.code, body, self.model) from exc
        except (socket.timeout, TimeoutError) as exc:
            raise LLMError(
                ERROR_TIMEOUT, f"The model provider did not answer within {self.timeout:.0f}s."
            ) from exc
        except urllib.error.URLError as exc:
            reason = getattr(exc, "reason", exc)
            if isinstance(reason, (socket.timeout, TimeoutError)):
                raise LLMError(
                    ERROR_TIMEOUT,
                    f"The model provider did not answer within {self.timeout:.0f}s.",
                ) from exc
            raise LLMError(
                ERROR_UNREACHABLE,
                f"Could not reach the model provider at {self.base_url}: {reason}",
            ) from exc
        except (ConnectionError, OSError) as exc:
            raise LLMError(
                ERROR_UNREACHABLE,
                f"Could not reach the model provider at {self.base_url}: {exc}",
            ) from exc

    # ── Discovery ────────────────────────────────────────────────────
    def list_models(self) -> list[str]:
        """Return model ids advertised by ``GET /models`` (raises :class:`LLMError`)."""
        with self._open("/models", None) as response:
            try:
                data = json.loads(response.read().decode("utf-8"))
            except ValueError as exc:
                raise LLMError(
                    ERROR_BAD_RESPONSE, "The provider returned a malformed model list."
                ) from exc
        items = data.get("data") if isinstance(data, dict) else data
        if not isinstance(items, list):
            raise LLMError(ERROR_BAD_RESPONSE, "The provider returned a malformed model list.")
        ids = [str(m.get("id")) for m in items if isinstance(m, dict) and m.get("id")]
        return sorted(set(ids))

    # ── Chat ─────────────────────────────────────────────────────────
    def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        temperature: float = 0.0,
        max_tokens: int = 1024,
        on_token: Callable[[str], None] | None = None,
        stream: bool = True,
    ) -> ChatResult:
        """Run one chat completion. Retries transient failures; raises :class:`LLMError`."""
        attempt = 0
        while True:
            emitted = False

            def _forward(text: str) -> None:
                nonlocal emitted
                emitted = True
                if on_token is not None:
                    on_token(text)

            try:
                return self._chat_once(
                    messages,
                    tools=tools,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    on_token=_forward,
                    stream=stream,
                )
            except LLMError as exc:
                # Never retry once text reached the caller: it would be duplicated.
                if not exc.retryable or emitted or attempt >= self.max_retries:
                    raise
                attempt += 1
                time.sleep(self.retry_backoff * attempt)

    def _chat_once(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None,
        temperature: float,
        max_tokens: int,
        on_token: Callable[[str], None],
        stream: bool,
    ) -> ChatResult:
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "stream": stream,
        }
        if tools:
            payload["tools"] = tools
        if stream and self._send_stream_options:
            payload["stream_options"] = {"include_usage": True}

        try:
            response = self._open("/chat/completions", payload)
        except LLMError as exc:
            # Some gateways reject the (optional) stream_options field. Retry once without
            # it; usage is then reported as unmeasured rather than guessed.
            if (
                exc.code == ERROR_BAD_REQUEST
                and "stream_options" in exc.message
                and self._send_stream_options
            ):
                self._send_stream_options = False
                payload.pop("stream_options", None)
                response = self._open("/chat/completions", payload)
            else:
                raise

        with response:
            content_type = (response.headers.get("Content-Type") or "").lower()
            if stream and "text/event-stream" in content_type:
                return self._read_stream(response, on_token)
            try:
                data = json.loads(response.read().decode("utf-8"))
            except ValueError as exc:
                raise LLMError(
                    ERROR_BAD_RESPONSE, "The model provider returned a malformed response."
                ) from exc
        result = self._parse_completion(data)
        if result.content:
            on_token(result.content)
        return result

    # ── Response parsing ─────────────────────────────────────────────
    def _parse_completion(self, data: Any) -> ChatResult:
        if not isinstance(data, dict) or not data.get("choices"):
            raise LLMError(ERROR_BAD_RESPONSE, "The model provider returned no completion.")
        choice = data["choices"][0] or {}
        message = choice.get("message") or {}
        result = ChatResult(
            content=message.get("content") or "",
            finish_reason=choice.get("finish_reason") or "",
            model=str(data.get("model") or self.model),
            usage=_usage_from(data.get("usage")),
        )
        for index, raw in enumerate(message.get("tool_calls") or []):
            fn = (raw or {}).get("function") or {}
            result.tool_calls.append(
                _make_tool_call(
                    raw.get("id") or f"call_{index}", fn.get("name"), fn.get("arguments")
                )
            )
        return result

    def _read_stream(self, response: Any, on_token: Callable[[str], None]) -> ChatResult:
        content: list[str] = []
        partial_calls: dict[int, dict[str, Any]] = {}
        usage_block: Any = None
        finish_reason = ""
        model = self.model
        saw_chunk = False

        for data in _iter_sse(response):
            if data == "[DONE]":
                break
            try:
                chunk = json.loads(data)
            except ValueError:
                continue
            if not isinstance(chunk, dict):
                continue
            if chunk.get("error"):
                raise LLMError(
                    ERROR_UNAVAILABLE,
                    "The model provider failed mid-stream: "
                    + _extract_error_message(json.dumps(chunk)),
                )
            saw_chunk = True
            model = str(chunk.get("model") or model)
            if chunk.get("usage"):
                usage_block = chunk["usage"]
            for choice in chunk.get("choices") or []:
                delta = choice.get("delta") or {}
                text = delta.get("content")
                if text:
                    content.append(text)
                    on_token(text)
                for raw in delta.get("tool_calls") or []:
                    index = int(raw.get("index", len(partial_calls)))
                    slot = partial_calls.setdefault(index, {"id": "", "name": "", "arguments": ""})
                    if raw.get("id"):
                        slot["id"] = raw["id"]
                    fn = raw.get("function") or {}
                    if fn.get("name"):
                        slot["name"] = fn["name"]
                    if fn.get("arguments"):
                        slot["arguments"] += fn["arguments"]
                if choice.get("finish_reason"):
                    finish_reason = choice["finish_reason"]

        if not saw_chunk:
            raise LLMError(ERROR_BAD_RESPONSE, "The model provider returned an empty stream.")

        result = ChatResult(
            content="".join(content),
            finish_reason=finish_reason,
            model=model,
            usage=_usage_from(usage_block),
        )
        for index in sorted(partial_calls):
            slot = partial_calls[index]
            result.tool_calls.append(
                _make_tool_call(slot["id"] or f"call_{index}", slot["name"], slot["arguments"])
            )
        return result


def _usage_from(block: Any) -> Usage:
    if not isinstance(block, dict):
        return Usage(model_calls=1, measured=False)
    prompt = int(block.get("prompt_tokens") or 0)
    completion = int(block.get("completion_tokens") or 0)
    total = int(block.get("total_tokens") or (prompt + completion))
    return Usage(
        prompt_tokens=prompt,
        completion_tokens=completion,
        total_tokens=total,
        model_calls=1,
        measured=True,
    )


def _make_tool_call(call_id: str, name: Any, arguments: Any) -> ToolCall:
    raw = arguments if isinstance(arguments, str) else json.dumps(arguments or {})
    parsed: dict[str, Any] = {}
    parse_error = ""
    if isinstance(arguments, dict):
        parsed = arguments
    else:
        text = (raw or "").strip() or "{}"
        try:
            value = json.loads(text)
            if isinstance(value, dict):
                parsed = value
            else:
                parse_error = "tool arguments must be a JSON object"
        except ValueError as exc:
            parse_error = f"tool arguments are not valid JSON: {exc}"
    return ToolCall(
        id=str(call_id),
        name=str(name or ""),
        arguments=parsed,
        raw_arguments=raw or "",
        parse_error=parse_error,
    )


def _iter_sse(response: Any) -> Iterator[str]:
    """Yield the ``data:`` payload of each server-sent event."""
    buffer: list[str] = []
    for raw in response:
        line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
        if not line:
            if buffer:
                yield "\n".join(buffer)
                buffer = []
            continue
        if line.startswith(":"):
            continue
        if line.startswith("data:"):
            buffer.append(line[5:].lstrip())
    if buffer:
        yield "\n".join(buffer)


__all__ = [
    "ChatClient",
    "ChatResult",
    "LLMError",
    "ToolCall",
    "Usage",
    "normalize_base_url",
    "ERROR_AUTH",
    "ERROR_BAD_REQUEST",
    "ERROR_BAD_RESPONSE",
    "ERROR_MODEL_NOT_FOUND",
    "ERROR_RATE_LIMITED",
    "ERROR_TIMEOUT",
    "ERROR_TOOLS_UNSUPPORTED",
    "ERROR_UNAVAILABLE",
    "ERROR_UNREACHABLE",
]
