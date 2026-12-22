"""Network tools: fetch a web page, search Wikipedia.

Both tools reach the network, so the runtime only offers them when the specification grants
``permissions.network``. Requests are guarded against server-side request forgery: only
http(s), and by default never to loopback, private, link-local or metadata addresses — on the
first request *and* on every redirect hop.
"""

from __future__ import annotations

import html
import ipaddress
import json
import re
import socket
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from typing import Any, Mapping

from .base import ToolContext, ToolDefinition, ToolError, ToolResult

_MAX_BYTES = 1_000_000
_MAX_TEXT = 8000
_TIMEOUT = 15
_USER_AGENT = "agent-runtime/1.0 (+generated agent; web_fetch)"
#: Opt-in for self-hosted setups that must reach an intranet. Never set by the platform.
ALLOW_PRIVATE_ENV = "AGENT_ALLOW_PRIVATE_NETWORK"


def _is_public_address(address: str) -> bool:
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    return not (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def check_url(url: str, env: Mapping[str, str]) -> str:
    """Validate a URL for outbound requests. Returns the normalized URL or raises."""
    parsed = urllib.parse.urlsplit((url or "").strip())
    if parsed.scheme not in ("http", "https"):
        raise ToolError("Only http and https URLs can be fetched.")
    if not parsed.hostname:
        raise ToolError("The URL has no host.")
    if parsed.username or parsed.password:
        raise ToolError("URLs with embedded credentials are not allowed.")
    if str(env.get(ALLOW_PRIVATE_ENV, "")).lower() in ("1", "true", "yes"):
        return parsed.geturl()
    try:
        infos = socket.getaddrinfo(parsed.hostname, parsed.port or 0, proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise ToolError(f"Could not resolve host '{parsed.hostname}'.") from exc
    addresses = {info[4][0] for info in infos}
    if not addresses or not all(_is_public_address(a) for a in addresses):
        raise ToolError(
            f"'{parsed.hostname}' resolves to a private or local address, which is blocked."
        )
    return parsed.geturl()


class _GuardedRedirects(urllib.request.HTTPRedirectHandler):
    def __init__(self, env: Mapping[str, str]) -> None:
        self._env = env

    def redirect_request(
        self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str
    ) -> Any:
        check_url(newurl, self._env)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _http_get(url: str, env: Mapping[str, str], accept: str) -> tuple[bytes, str, str]:
    """GET with SSRF guard and size cap. Returns ``(body, content_type, final_url)``."""
    safe = check_url(url, env)
    opener = urllib.request.build_opener(_GuardedRedirects(env))
    request = urllib.request.Request(safe, headers={"User-Agent": _USER_AGENT, "Accept": accept})
    try:
        with opener.open(request, timeout=_TIMEOUT) as response:
            body = response.read(_MAX_BYTES + 1)
            content_type = (response.headers.get("Content-Type") or "").lower()
            final_url = response.geturl()
    except urllib.error.HTTPError as exc:
        raise ToolError(f"The server answered HTTP {exc.code} for {safe}.") from exc
    except (urllib.error.URLError, socket.timeout, TimeoutError, OSError) as exc:
        reason = getattr(exc, "reason", exc)
        raise ToolError(f"Could not fetch {safe}: {reason}") from exc
    if len(body) > _MAX_BYTES:
        body = body[:_MAX_BYTES]
    return body, content_type, final_url


class _TextExtractor(HTMLParser):
    _SKIP = {"script", "style", "noscript", "template", "svg", "head", "nav", "footer", "form"}
    _BLOCK = {
        "p",
        "div",
        "br",
        "li",
        "tr",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "section",
        "article",
    }

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.title = ""
        self._skip_depth = 0
        self._in_title = False

    def handle_starttag(self, tag: str, attrs: Any) -> None:
        if tag == "title":
            self._in_title = True
        if tag in self._SKIP and tag != "head":
            self._skip_depth += 1
        elif tag in self._BLOCK:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag == "title":
            self._in_title = False
        if tag in self._SKIP and tag != "head" and self._skip_depth:
            self._skip_depth -= 1
        elif tag in self._BLOCK:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title += data
            return
        if not self._skip_depth:
            self.parts.append(data)


def html_to_text(markup: str) -> tuple[str, str]:
    """Return ``(title, readable_text)`` for an HTML document."""
    parser = _TextExtractor()
    try:
        parser.feed(markup)
    except Exception:  # noqa: BLE001 - malformed markup: keep what was parsed
        pass
    text = "".join(parser.parts)
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    text = re.sub(r"\n\s*\n+", "\n\n", text)
    return parser.title.strip(), text.strip()


def _decode(body: bytes, content_type: str) -> str:
    match = re.search(r"charset=([\w-]+)", content_type)
    for encoding in filter(None, [match.group(1) if match else None, "utf-8", "latin-1"]):
        try:
            return body.decode(encoding)
        except (UnicodeDecodeError, LookupError):
            continue
    return body.decode("utf-8", errors="replace")


def _fetch(arguments: dict[str, Any], context: ToolContext) -> ToolResult:
    body, content_type, final_url = _http_get(
        str(arguments["url"]), context.env, "text/html, text/plain, application/json;q=0.9"
    )
    if not any(kind in content_type for kind in ("text/", "json", "xml")) and content_type:
        raise ToolError(f"The URL returned '{content_type}', which is not readable text.")
    raw = _decode(body, content_type)
    if "html" in content_type or raw.lstrip()[:15].lower().startswith(("<!doctype", "<html")):
        title, text = html_to_text(raw)
    else:
        title, text = "", raw.strip()
    if not text:
        raise ToolError("The page contained no readable text.")
    truncated = len(text) > _MAX_TEXT
    text = text[:_MAX_TEXT]
    source = {
        "kind": "web",
        "title": title or final_url,
        "locator": final_url,
        "snippet": text[:240],
        "ref": final_url,
    }
    number = context.cite(source) if context.cite else 0
    source["n"] = number
    note = "\n\n(Page truncated.)" if truncated else ""
    return ToolResult(
        content=f"[{number}] {title or final_url}\n{final_url}\n\n{text}{note}", sources=[source]
    )


def _search(arguments: dict[str, Any], context: ToolContext) -> ToolResult:
    query = str(arguments["query"]).strip()
    limit = int(arguments.get("max_results") or 5)
    language = re.sub(r"[^a-z-]", "", str(context.inputs.get("language", "en")).lower()) or "en"
    params = urllib.parse.urlencode(
        {
            "action": "query",
            "list": "search",
            "srsearch": query,
            "srlimit": limit,
            "format": "json",
            "utf8": 1,
        }
    )
    url = f"https://{language}.wikipedia.org/w/api.php?{params}"
    body, _content_type, _final = _http_get(url, context.env, "application/json")
    try:
        hits = json.loads(body.decode("utf-8"))["query"]["search"]
    except (ValueError, KeyError, TypeError) as exc:
        raise ToolError("Wikipedia returned an unexpected response.") from exc
    if not hits:
        return ToolResult(content=f"Wikipedia has no results for '{query}'.")
    lines: list[str] = []
    sources: list[dict[str, Any]] = []
    for hit in hits:
        title = str(hit.get("title", ""))
        snippet = html.unescape(re.sub(r"<[^>]+>", "", str(hit.get("snippet", ""))))
        page = f"https://{language}.wikipedia.org/wiki/" + urllib.parse.quote(
            title.replace(" ", "_")
        )
        source = {"kind": "web", "title": title, "locator": page, "snippet": snippet, "ref": page}
        number = context.cite(source) if context.cite else 0
        source["n"] = number
        sources.append(source)
        lines.append(f"[{number}] {title}\n{page}\n{snippet}")
    return ToolResult(content="\n\n".join(lines), sources=sources)


WEB_FETCH = ToolDefinition(
    name="web_fetch",
    title="Read a web page",
    description=(
        "Download a public web page and return its readable text with a citation number. "
        "Use it to read a source in full before relying on it."
    ),
    parameters={
        "type": "object",
        "properties": {
            "url": {"type": "string", "description": "Full http(s) URL.", "maxLength": 2000}
        },
        "required": ["url"],
        "additionalProperties": False,
    },
    returns="Page title, final URL and up to 8000 characters of text.",
    handler=_fetch,
    network=True,
    restrictions=(
        "GET only; http(s) only; private, loopback and metadata addresses are blocked; "
        "1 MB download cap; 15 s timeout."
    ),
)

WEB_SEARCH = ToolDefinition(
    name="web_search",
    title="Search Wikipedia",
    description=(
        "Search Wikipedia and return matching articles with a short excerpt, a URL and a "
        "citation number. Follow up with web_fetch to read an article before citing it."
    ),
    parameters={
        "type": "object",
        "properties": {
            "query": {"type": "string", "description": "Search terms.", "maxLength": 300},
            "max_results": {
                "type": "integer",
                "description": "How many results (default 5).",
                "minimum": 1,
                "maximum": 10,
            },
        },
        "required": ["query"],
        "additionalProperties": False,
    },
    returns="Article titles, URLs and excerpts.",
    handler=_search,
    network=True,
    restrictions="Searches Wikipedia only (no API key needed). Read-only.",
)

__all__ = ["ALLOW_PRIVATE_ENV", "WEB_FETCH", "WEB_SEARCH", "check_url", "html_to_text"]
