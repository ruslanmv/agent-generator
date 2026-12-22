"""Workflow execution on LangGraph.

The specification's tasks form a directed acyclic graph through ``depends_on``. Each task
becomes a LangGraph node; edges follow the dependencies, so independent tasks run in the same
superstep and a task with several prerequisites waits for all of them.
"""

from __future__ import annotations

import operator
from typing import Annotated, Any, Callable, Mapping, TypedDict

NODE_PREFIX = "task__"


class WorkflowState(TypedDict):
    #: task id → that task's output. Merged across parallel branches.
    outputs: Annotated[dict[str, str], operator.or_]


def ordered_tasks(spec: Mapping[str, Any]) -> list[dict[str, Any]]:
    return [dict(t) for t in spec.get("tasks") or []]


def leaf_task_ids(spec: Mapping[str, Any]) -> list[str]:
    """Tasks nothing else depends on — their outputs are the workflow's result."""
    tasks = ordered_tasks(spec)
    depended = {dep for t in tasks for dep in t.get("depends_on") or []}
    return [str(t["id"]) for t in tasks if t["id"] not in depended]


def build_workflow(
    spec: Mapping[str, Any],
    run_task: Callable[[dict[str, Any], dict[str, str]], str],
) -> Any:
    """Compile the specification's task graph. ``run_task(task, upstream_outputs) -> str``."""
    try:
        from langgraph.graph import END, START, StateGraph
    except ImportError as exc:  # pragma: no cover - dependency is declared
        raise RuntimeError(
            "LangGraph is required to run this agent. Install it with:  pip install langgraph"
        ) from exc

    tasks = ordered_tasks(spec)
    if not tasks:
        raise ValueError("The specification has no tasks.")
    graph = StateGraph(WorkflowState)

    def make_node(task: dict[str, Any]) -> Callable[[WorkflowState], dict[str, Any]]:
        def node(state: WorkflowState) -> dict[str, Any]:
            done = state.get("outputs") or {}
            upstream = {dep: done[dep] for dep in task.get("depends_on") or [] if dep in done}
            return {"outputs": {str(task["id"]): run_task(task, upstream)}}

        return node

    for task in tasks:
        graph.add_node(NODE_PREFIX + str(task["id"]), make_node(task))
    for task in tasks:
        name = NODE_PREFIX + str(task["id"])
        deps = [NODE_PREFIX + str(d) for d in task.get("depends_on") or []]
        if not deps:
            graph.add_edge(START, name)
        elif len(deps) == 1:
            graph.add_edge(deps[0], name)
        else:
            graph.add_edge(deps, name)
    for leaf in leaf_task_ids(spec):
        graph.add_edge(NODE_PREFIX + leaf, END)
    return graph.compile()


def run_workflow(
    spec: Mapping[str, Any],
    run_task: Callable[[dict[str, Any], dict[str, str]], str],
) -> dict[str, str]:
    """Execute every task and return ``task id → output``."""
    app = build_workflow(spec, run_task)
    tasks = ordered_tasks(spec)
    final = app.invoke({"outputs": {}}, config={"recursion_limit": len(tasks) + 10})
    return dict(final.get("outputs") or {})


__all__ = [
    "NODE_PREFIX",
    "WorkflowState",
    "build_workflow",
    "leaf_task_ids",
    "ordered_tasks",
    "run_workflow",
]
