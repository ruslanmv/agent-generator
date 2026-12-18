"""Find real content on a running platform for the browser checks to open.

The browser checks (mobile_audit.py, mobile_touch.py, mobile_perf.py, desktop_check.py)
visit agent and run pages. Instead of fixed IDs they ask the server (local sign-in mode,
as run_platform.py starts it) for:

* ``agent``        an agent with documents if there is one, else the first agent;
* ``tests_agent``  an agent with Test Lab cases, else ``agent``;
* ``run``          a succeeded run, else the newest run;
* ``failed_run``   a failed run, if any.

Pages that need something the server does not have are skipped and reported, never
faked. Standard library only.
"""

from __future__ import annotations

import json
import urllib.request
from dataclasses import dataclass


@dataclass(frozen=True)
class Targets:
    agent: str | None
    tests_agent: str | None
    run: str | None
    failed_run: str | None


def _get(base: str, path: str) -> object:
    with urllib.request.urlopen(base.rstrip("/") + path, timeout=10) as reply:
        return json.load(reply)


def discover(base: str) -> Targets:
    agents = [a["id"] for a in _get(base, "/api/v1/agents")]  # type: ignore[union-attr]
    with_docs = next(
        (a for a in agents if _get(base, f"/api/v1/agents/{a}/knowledge")["files"]),  # type: ignore[index]
        agents[0] if agents else None,
    )
    with_tests = next((a for a in agents if _get(base, f"/api/v1/agents/{a}/test-cases")), with_docs)
    runs = _get(base, "/api/v1/runs")
    ok = next((r["id"] for r in runs if r["status"] == "succeeded"), runs[0]["id"] if runs else None)  # type: ignore[index,union-attr]
    failed = next((r["id"] for r in runs if r["status"] == "failed"), None)  # type: ignore[union-attr]
    return Targets(agent=with_docs, tests_agent=with_tests, run=ok, failed_run=failed)


def resolve(routes: list[tuple[str, str]], targets: Targets) -> list[tuple[str, str]]:
    """Fill ``{agent}``, ``{tests_agent}``, ``{run}``, ``{failed_run}``; drop routes that cannot be."""
    values = {k: v for k, v in vars(targets).items() if v}
    usable: list[tuple[str, str]] = []
    for name, path in routes:
        try:
            usable.append((name, path.format(**values)))
        except KeyError as missing:
            print(f"skipped {name}: the server has no {missing.args[0]} to open")
    return usable
