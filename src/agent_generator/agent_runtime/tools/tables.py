"""Tabular data tools (CSV): describe a table and compute exact aggregates.

Numbers are computed by this code, not by the model. Queries are structured (filter, group,
aggregate, sort) — there is no SQL and no expression evaluation, so a query cannot execute
code or touch anything except the agent's own files.
"""

from __future__ import annotations

import math
import re
import statistics
from pathlib import Path
from typing import Any

from ..knowledge import IngestError, read_csv_rows
from .base import ToolContext, ToolDefinition, ToolError, ToolResult

_MAX_ROWS = 200_000
_NUMBER_RE = re.compile(r"^[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?([eE][-+]?\d+)?$")
_OPS = ("eq", "ne", "gt", "gte", "lt", "lte", "contains")
_AGGS = ("count", "sum", "mean", "min", "max", "median")


def _to_number(value: str) -> float | None:
    text = value.strip()
    if not text:
        return None
    percent = text.endswith("%")
    if percent:
        text = text[:-1].strip()
    text = text.lstrip("$€£").strip()
    if not text or not _NUMBER_RE.match(text):
        return None
    try:
        number = float(text.replace(",", ""))
    except ValueError:
        return None
    return number / 100 if percent else number


def _available(context: ToolContext) -> list[str]:
    if context.files_dir is None or not context.files_dir.is_dir():
        return []
    return sorted(p.name for p in context.files_dir.iterdir() if p.suffix.lower() == ".csv")


def _load(context: ToolContext, name: str) -> tuple[str, list[str], list[list[str]]]:
    files = _available(context)
    if not files:
        raise ToolError("No CSV files are attached to this agent. Ask the user to add one.")
    wanted = (name or "").strip()
    if not wanted and len(files) == 1:
        wanted = files[0]
    match = next((f for f in files if f.lower() == wanted.lower()), None)
    if match is None:
        partial = [f for f in files if wanted and wanted.lower() in f.lower()]
        match = partial[0] if len(partial) == 1 else None
    if match is None:
        raise ToolError(f"No table named '{name}'. Available: {', '.join(files)}.")
    # ``match`` comes from a directory listing, never from model text, so it cannot escape
    # the files directory.
    path = Path(context.files_dir) / match  # type: ignore[arg-type]
    try:
        header, rows = read_csv_rows(path.read_bytes(), match)
    except IngestError as exc:
        raise ToolError(str(exc)) from exc
    if len(rows) > _MAX_ROWS:
        raise ToolError(f"'{match}' has more than {_MAX_ROWS} rows, which is too large.")
    return match, header, rows


def _column(header: list[str], name: str) -> int:
    for index, column in enumerate(header):
        if column.lower() == str(name).strip().lower():
            return index
    raise ToolError(f"Unknown column '{name}'. Columns: {', '.join(header)}.")


def _fmt(value: Any) -> str:
    if isinstance(value, float):
        if math.isnan(value):
            return "n/a"
        if value.is_integer() and abs(value) < 1e15:
            return str(int(value))
        return f"{value:.4f}".rstrip("0").rstrip(".")
    return str(value)


def _describe(arguments: dict[str, Any], context: ToolContext) -> ToolResult:
    name, header, rows = _load(context, str(arguments.get("table") or ""))
    lines = [f"Table '{name}': {len(rows)} rows, {len(header)} columns."]
    for index, column in enumerate(header):
        values = [row[index] for row in rows if row[index].strip()]
        numbers = [n for n in (_to_number(v) for v in values) if n is not None]
        if values and len(numbers) >= 0.9 * len(values):
            lines.append(
                f"- {column} (number): min {_fmt(min(numbers))}, max {_fmt(max(numbers))}, "
                f"mean {_fmt(statistics.fmean(numbers))}, sum {_fmt(math.fsum(numbers))}, "
                f"{len(rows) - len(values)} empty"
            )
        else:
            distinct = sorted(set(values))
            preview = ", ".join(distinct[:8]) + (" …" if len(distinct) > 8 else "")
            lines.append(
                f"- {column} (text): {len(distinct)} distinct values"
                + (f" — {preview}" if distinct else "")
                + f", {len(rows) - len(values)} empty"
            )
    sample = rows[:3]
    if sample:
        lines.append("First rows:")
        lines.extend("  " + " | ".join(row) for row in sample)
    source = {
        "kind": "table",
        "title": name,
        "locator": f"{len(rows)} rows",
        "snippet": "",
        "ref": name,
    }
    if context.cite:
        source["n"] = context.cite(source)
    return ToolResult(content="\n".join(lines), sources=[source])


def _matches(cell: str, op: str, target: Any) -> bool:
    left_num, right_num = _to_number(cell), _to_number(str(target))
    if op == "contains":
        return str(target).lower() in cell.lower()
    if left_num is not None and right_num is not None:
        left: Any = left_num
        right: Any = right_num
    else:
        left, right = cell.strip().lower(), str(target).strip().lower()
    if op == "eq":
        return bool(left == right)
    if op == "ne":
        return bool(left != right)
    if op == "gt":
        return bool(left > right)
    if op == "gte":
        return bool(left >= right)
    if op == "lt":
        return bool(left < right)
    return bool(left <= right)


def _aggregate(op: str, cells: list[str]) -> float:
    if op == "count":
        return float(len([c for c in cells if c.strip()]))
    numbers = [n for n in (_to_number(c) for c in cells) if n is not None]
    if not numbers:
        return float("nan")
    if op == "sum":
        return math.fsum(numbers)
    if op == "mean":
        return statistics.fmean(numbers)
    if op == "min":
        return min(numbers)
    if op == "max":
        return max(numbers)
    return statistics.median(numbers)


def _query(arguments: dict[str, Any], context: ToolContext) -> ToolResult:
    name, header, rows = _load(context, str(arguments.get("table") or ""))

    for condition in arguments.get("filters") or []:
        if not isinstance(condition, dict):
            raise ToolError("Each filter must be an object with column, op and value.")
        op = str(condition.get("op", "eq"))
        if op not in _OPS:
            raise ToolError(f"Unknown filter op '{op}'. Use one of: {', '.join(_OPS)}.")
        index = _column(header, condition.get("column", ""))
        target = condition.get("value", "")
        rows = [row for row in rows if _matches(row[index], op, target)]

    group_by = [str(c) for c in (arguments.get("group_by") or [])]
    aggregations = arguments.get("aggregations") or []
    limit = int(arguments.get("limit") or 20)
    matched = len(rows)

    if aggregations:
        specs: list[tuple[str, int, str]] = []
        for item in aggregations:
            if not isinstance(item, dict):
                raise ToolError("Each aggregation must be an object with column and op.")
            op = str(item.get("op", "count"))
            if op not in _AGGS:
                raise ToolError(f"Unknown aggregation '{op}'. Use one of: {', '.join(_AGGS)}.")
            index = _column(header, item.get("column", header[0]))
            specs.append((op, index, f"{op}({header[index]})"))
        group_indexes = [_column(header, c) for c in group_by]
        groups: dict[tuple[str, ...], list[list[str]]] = {}
        for row in rows:
            groups.setdefault(tuple(row[i] for i in group_indexes), []).append(row)
        out_header = [header[i] for i in group_indexes] + [label for _, _, label in specs]
        out_rows: list[list[Any]] = [
            list(key) + [_aggregate(op, [r[i] for r in members]) for op, i, _ in specs]
            for key, members in groups.items()
        ]
    else:
        out_header = header
        out_rows = [list(row) for row in rows]

    sort = arguments.get("sort_by")
    if sort:
        if str(sort) not in out_header:
            raise ToolError(f"Cannot sort by '{sort}'. Columns: {', '.join(out_header)}.")
        position = out_header.index(str(sort))

        def key(row: list[Any]) -> tuple[int, Any]:
            value = row[position]
            number = value if isinstance(value, float) else _to_number(str(value))
            if number is None or (isinstance(number, float) and math.isnan(number)):
                return (1, str(value).lower())
            return (0, number)

        out_rows.sort(key=key, reverse=bool(arguments.get("descending")))

    shown = out_rows[:limit]
    lines = [
        f"Table '{name}': {matched} rows matched"
        + (f", {len(out_rows)} groups" if aggregations and group_by else "")
        + ".",
        " | ".join(out_header),
    ]
    lines.extend(" | ".join(_fmt(v) for v in row) for row in shown)
    if len(out_rows) > len(shown):
        lines.append(f"… {len(out_rows) - len(shown)} more rows not shown (raise 'limit').")
    source = {
        "kind": "table",
        "title": name,
        "locator": f"{matched} rows matched",
        "snippet": "",
        "ref": name,
    }
    if context.cite:
        source["n"] = context.cite(source)
    return ToolResult(content="\n".join(lines), sources=[source])


DESCRIBE_TABLE = ToolDefinition(
    name="describe_table",
    title="Describe a table",
    description=(
        "Summarize a CSV table: row count, columns, column types, min/max/mean/sum for "
        "numeric columns and the first rows. Call this first to learn the column names."
    ),
    parameters={
        "type": "object",
        "properties": {
            "table": {
                "type": "string",
                "description": "CSV file name. Optional when only one table is attached.",
                "maxLength": 300,
            }
        },
        "additionalProperties": False,
    },
    returns="Row count, column list with types and statistics, and sample rows.",
    handler=_describe,
    restrictions="Reads only CSV files attached to this agent.",
)

QUERY_TABLE = ToolDefinition(
    name="query_table",
    title="Query a table",
    description=(
        "Filter, group and aggregate a CSV table and return exact results. Use this for "
        "every number you report (totals, averages, counts, rankings)."
    ),
    parameters={
        "type": "object",
        "properties": {
            "table": {"type": "string", "description": "CSV file name.", "maxLength": 300},
            "filters": {
                "type": "array",
                "description": "Row conditions, all must hold.",
                "items": {
                    "type": "object",
                    "properties": {
                        "column": {"type": "string"},
                        "op": {"type": "string", "enum": list(_OPS)},
                        "value": {"type": "string"},
                    },
                    "required": ["column", "op", "value"],
                },
            },
            "group_by": {
                "type": "array",
                "description": "Columns to group by.",
                "items": {"type": "string"},
            },
            "aggregations": {
                "type": "array",
                "description": "Aggregates to compute, e.g. {'column': 'revenue', 'op': 'sum'}.",
                "items": {
                    "type": "object",
                    "properties": {
                        "column": {"type": "string"},
                        "op": {"type": "string", "enum": list(_AGGS)},
                    },
                    "required": ["column", "op"],
                },
            },
            "sort_by": {
                "type": "string",
                "description": "Output column to sort by, e.g. 'sum(revenue)'.",
            },
            "descending": {"type": "boolean", "description": "Sort largest first."},
            "limit": {
                "type": "integer",
                "description": "Maximum rows to return (default 20).",
                "minimum": 1,
                "maximum": 200,
            },
        },
        "additionalProperties": False,
    },
    returns="A result table with the matched row count.",
    handler=_query,
    restrictions="Reads only CSV files attached to this agent; no SQL, no expressions.",
)

__all__ = ["DESCRIBE_TABLE", "QUERY_TABLE"]
