"""Evaluate a user-supplied regular expression without risking the API process.

Python's ``re`` has no timeout and holds the GIL while matching, so a pattern with
catastrophic backtracking (``(a+)+$``) could freeze the whole service. Test Lab patterns
are therefore matched in a short-lived child interpreter that is killed when it runs out
of time. The child gets only the pattern and the text on stdin, a scrubbed environment and
no site packages.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys

#: Patterns are short (validated at save time); the subject is a run's stored output.
MAX_TEXT_CHARS = 50_000
DEFAULT_TIMEOUT_SECONDS = 2.0

_CHILD = (
    "import json, re, sys\n"
    "job = json.loads(sys.stdin.read())\n"
    "flags = re.IGNORECASE if job['ignore_case'] else 0\n"
    "m = re.search(job['pattern'], job['text'], flags)\n"
    "sys.stdout.write(json.dumps({'span': [m.start(), m.end()] if m else None}))\n"
)
_ENV_KEYS = ("SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "PATH", "LANG", "LC_ALL")


class RegexTimeout(Exception):
    """The pattern did not finish in time (usually catastrophic backtracking)."""


class RegexFailed(Exception):
    """The child could not evaluate the pattern."""


def search(
    pattern: str,
    text: str,
    *,
    ignore_case: bool = False,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
) -> tuple[int, int] | None:
    """Return the ``(start, end)`` of the first match, ``None`` when there is none.

    Raises :class:`RegexTimeout` or :class:`RegexFailed`. Blocking: call it from a thread.
    """
    job = json.dumps(
        {"pattern": pattern, "text": text[:MAX_TEXT_CHARS], "ignore_case": bool(ignore_case)}
    )
    env = {key: os.environ[key] for key in _ENV_KEYS if key in os.environ}
    try:
        done = subprocess.run(  # noqa: S603 — fixed argv, no shell; data travels on stdin
            [sys.executable, "-I", "-S", "-c", _CHILD],
            input=job,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=timeout,
            env=env,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:  # subprocess.run kills the child
        raise RegexTimeout(f"The pattern took longer than {timeout:g} s to evaluate.") from exc
    if done.returncode != 0:
        raise RegexFailed("The pattern could not be evaluated.")
    try:
        span = json.loads(done.stdout).get("span")
    except ValueError as exc:
        raise RegexFailed("The pattern could not be evaluated.") from exc
    return (int(span[0]), int(span[1])) if span else None
