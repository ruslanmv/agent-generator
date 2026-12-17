"""Calculator: exact arithmetic without evaluating arbitrary code.

The expression is parsed to an AST and only a whitelist of numeric nodes is interpreted.
There is no ``eval``; names, attribute access, calls to unknown functions and oversized
exponents are rejected.
"""

from __future__ import annotations

import ast
import math
import operator
from typing import Any, Callable

from .base import ToolContext, ToolDefinition, ToolError, ToolResult

_BINARY: dict[type, Callable[[Any, Any], Any]] = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
}
_UNARY: dict[type, Callable[[Any], Any]] = {ast.UAdd: operator.pos, ast.USub: operator.neg}
_FUNCTIONS: dict[str, Callable[..., Any]] = {
    "abs": abs,
    "round": round,
    "min": min,
    "max": max,
    "sqrt": math.sqrt,
    "log": math.log,
    "log10": math.log10,
    "exp": math.exp,
    "floor": math.floor,
    "ceil": math.ceil,
}
_CONSTANTS = {"pi": math.pi, "e": math.e}
_MAX_NODES = 200
_MAX_MAGNITUDE = 1e308


def evaluate(expression: str) -> float | int:
    """Evaluate an arithmetic expression. Raises :class:`ToolError` on anything else."""
    text = (expression or "").strip().replace("^", "**")
    if not text:
        raise ToolError("The expression is empty.")
    if len(text) > 500:
        raise ToolError("The expression is too long.")
    try:
        tree = ast.parse(text, mode="eval")
    except SyntaxError as exc:
        raise ToolError(f"Not a valid arithmetic expression: {exc.msg}.") from exc
    if sum(1 for _ in ast.walk(tree)) > _MAX_NODES:
        raise ToolError("The expression is too complex.")
    try:
        value = _eval(tree.body)
    except ZeroDivisionError as exc:
        raise ToolError("Division by zero.") from exc
    except (OverflowError, ValueError) as exc:
        raise ToolError(f"The expression cannot be computed: {exc}.") from exc
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        raise ToolError("The result is not a finite number.")
    return value


def _eval(node: ast.AST) -> Any:
    if isinstance(node, ast.Constant):
        if isinstance(node.value, bool) or not isinstance(node.value, (int, float)):
            raise ToolError("Only numbers are allowed.")
        return node.value
    if isinstance(node, ast.Name):
        if node.id in _CONSTANTS:
            return _CONSTANTS[node.id]
        raise ToolError(f"Unknown name '{node.id}'.")
    if isinstance(node, ast.BinOp) and type(node.op) in _BINARY:
        left, right = _eval(node.left), _eval(node.right)
        if isinstance(node.op, ast.Pow) and (abs(right) > 200 or abs(left) > 1e6):
            raise ToolError("Exponent too large.")
        result = _BINARY[type(node.op)](left, right)
        if isinstance(result, (int, float)) and abs(result) > _MAX_MAGNITUDE:
            raise ToolError("The result is too large.")
        return result
    if isinstance(node, ast.UnaryOp) and type(node.op) in _UNARY:
        return _UNARY[type(node.op)](_eval(node.operand))
    if isinstance(node, ast.Call):
        if not isinstance(node.func, ast.Name) or node.func.id not in _FUNCTIONS or node.keywords:
            raise ToolError("Only these functions are allowed: " + ", ".join(sorted(_FUNCTIONS)))
        return _FUNCTIONS[node.func.id](*[_eval(arg) for arg in node.args])
    raise ToolError("Only arithmetic is allowed.")


def _handle(arguments: dict[str, Any], _context: ToolContext) -> ToolResult:
    expression = str(arguments["expression"])
    value = evaluate(expression)
    if isinstance(value, float) and value.is_integer() and abs(value) < 1e15:
        value = int(value)
    rendered = repr(round(value, 10)) if isinstance(value, float) else str(value)
    return ToolResult(content=f"{expression.strip()} = {rendered}")


CALCULATOR = ToolDefinition(
    name="calculator",
    title="Calculator",
    description=(
        "Evaluate an arithmetic expression exactly. Use it for any calculation instead of "
        "computing in your head. Supports + - * / // % ** and abs, round, min, max, sqrt, "
        "log, log10, exp, floor, ceil."
    ),
    parameters={
        "type": "object",
        "properties": {
            "expression": {
                "type": "string",
                "description": "Arithmetic expression, e.g. '(1250 * 0.2) / 12'.",
                "maxLength": 500,
            }
        },
        "required": ["expression"],
        "additionalProperties": False,
    },
    returns="The expression and its numeric result.",
    handler=_handle,
    restrictions="Arithmetic only; no code execution, no variables.",
)

__all__ = ["CALCULATOR", "evaluate"]
