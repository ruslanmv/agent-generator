"""Knowledge-base tools: search passages, list documents, read a document."""

from __future__ import annotations

from typing import Any

from .base import ToolContext, ToolDefinition, ToolError, ToolResult


def _index(context: ToolContext) -> Any:
    if context.knowledge is None or len(context.knowledge) == 0:
        raise ToolError(
            "The knowledge base is empty. Ask the user to add documents before answering "
            "from them."
        )
    return context.knowledge


def _cite(context: ToolContext, source: dict[str, Any]) -> int:
    return context.cite(source) if context.cite else 0


def _search(arguments: dict[str, Any], context: ToolContext) -> ToolResult:
    index = _index(context)
    default_k = int((context.spec.get("knowledge") or {}).get("top_k", 4))
    top_k = int(arguments.get("top_k") or default_k)
    hits = index.search(str(arguments["query"]), top_k=top_k)
    if not hits:
        return ToolResult(
            content="No passage in the knowledge base matches that query. "
            "Try different keywords, or tell the user the documents do not cover it."
        )
    lines: list[str] = []
    sources: list[dict[str, Any]] = []
    for chunk, score in hits:
        source = {
            "kind": "document",
            "title": chunk.document,
            "locator": chunk.locator,
            "snippet": chunk.text[:240],
            "ref": chunk.id,
        }
        number = _cite(context, source)
        source["n"] = number
        sources.append(source)
        where = f"{chunk.document}, {chunk.locator}" if chunk.locator else chunk.document
        lines.append(f"[{number}] ({where})\n{chunk.text}")
    return ToolResult(content="\n\n".join(lines), sources=sources)


def _list(_arguments: dict[str, Any], context: ToolContext) -> ToolResult:
    index = _index(context)
    lines = [
        f"- {d['document']} ({d['passages']} passages, {d['characters']} characters)"
        for d in index.documents()
    ]
    return ToolResult(content="Documents in the knowledge base:\n" + "\n".join(lines))


def _read(arguments: dict[str, Any], context: ToolContext) -> ToolResult:
    index = _index(context)
    offset = int(arguments.get("offset") or 0)
    name = str(arguments["document"])
    try:
        text, total, resolved = index.read(name, offset=offset, limit=6000)
    except KeyError as exc:
        available = ", ".join(d["document"] for d in index.documents())
        raise ToolError(f"No document named '{name}'. Available: {available}.") from exc
    source = {
        "kind": "document",
        "title": resolved,
        "locator": "",
        "snippet": text[:240],
        "ref": resolved,
    }
    number = _cite(context, source)
    source["n"] = number
    end = offset + len(text)
    footer = (
        f"\n\n(Showing characters {offset}-{end} of {total}. "
        f"Call again with offset={end} for more.)"
        if end < total
        else f"\n\n(End of document — {total} characters.)"
    )
    return ToolResult(content=f"[{number}] {resolved}\n{text}{footer}", sources=[source])


KNOWLEDGE_SEARCH = ToolDefinition(
    name="knowledge_search",
    title="Search documents",
    description=(
        "Search the user's uploaded documents and return the most relevant passages, each "
        "with a citation number like [1]. Always use this before answering questions about "
        "the documents, and cite the numbers you relied on."
    ),
    parameters={
        "type": "object",
        "properties": {
            "query": {
                "type": "string",
                "description": "Keywords or a short question describing what to find.",
                "maxLength": 500,
            },
            "top_k": {
                "type": "integer",
                "description": "How many passages to return (default from the agent settings).",
                "minimum": 1,
                "maximum": 20,
            },
        },
        "required": ["query"],
        "additionalProperties": False,
    },
    returns="Numbered passages with document name and page/row locator.",
    handler=_search,
    needs_knowledge=True,
    restrictions="Reads only this agent's own documents.",
)

LIST_DOCUMENTS = ToolDefinition(
    name="list_documents",
    title="List documents",
    description="List the documents available in the knowledge base.",
    parameters={"type": "object", "properties": {}, "additionalProperties": False},
    returns="Document names with their size.",
    handler=_list,
    needs_knowledge=True,
    restrictions="Reads only this agent's own documents.",
)

READ_DOCUMENT = ToolDefinition(
    name="read_document",
    title="Read a document",
    description=(
        "Read a document from the knowledge base from start to end, 6000 characters at a "
        "time. Use this to summarize a whole document."
    ),
    parameters={
        "type": "object",
        "properties": {
            "document": {"type": "string", "description": "Document name.", "maxLength": 300},
            "offset": {
                "type": "integer",
                "description": "Character offset to continue from (default 0).",
                "minimum": 0,
            },
        },
        "required": ["document"],
        "additionalProperties": False,
    },
    returns="A slice of the document text and how to request the next slice.",
    handler=_read,
    needs_knowledge=True,
    restrictions="Reads only this agent's own documents.",
)

__all__ = ["KNOWLEDGE_SEARCH", "LIST_DOCUMENTS", "READ_DOCUMENT"]
