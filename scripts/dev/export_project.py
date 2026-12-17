"""Generate the exported project for a specification, check it, and optionally run its tests.

    .venv/Scripts/python.exe scripts/dev/export_project.py OUT_DIR                 # built-in sample spec
    python scripts/dev/export_project.py OUT_DIR --spec my-agent.spec.json --test

Checks that generation is deterministic (two builds are byte-identical) and that the
manifest checksums verify. With --test it runs the project's own unit tests with an
isolated interpreter (`python -I`), the way a user would after downloading it.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

from agent_generator.application.runtime_project import build_runtime_project, spec_hash, verify_manifest
from agent_generator.domain.project_spec import ProjectSpec

SAMPLE = {
    "name": "doc-assistant",
    "description": 'Answers questions about "your" documents',
    "framework": "langgraph",
    "llm": {"provider": "openai-compatible", "model": "qwen2.5:3b", "temperature": 0, "max_tokens": 400},
    "instructions": 'Answer briefly. Quotes like """this""" must stay data, never code.',
    "agents": [
        {"id": "researcher", "role": "Researcher", "goal": "Find facts", "tools": ["knowledge_search"]},
        {"id": "writer", "role": "Writer", "goal": "Write the answer", "tools": ["calculator"]},
    ],
    "tasks": [
        {
            "id": "research",
            "description": "Find the relevant passages.",
            "agent_id": "researcher",
            "expected_output": "Notes",
            "depends_on": [],
        },
        {
            "id": "write",
            "description": "Write the final answer.",
            "agent_id": "writer",
            "expected_output": "Answer",
            "depends_on": ["research"],
        },
    ],
    "tools": [
        {"id": "knowledge_search", "template": "knowledge_search", "inputs": {}},
        {"id": "calculator", "template": "calculator", "inputs": {}},
    ],
    "knowledge": {"enabled": True},
}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("out", type=Path)
    parser.add_argument("--spec", type=Path, help="ProjectSpec JSON file (default: a built-in sample)")
    parser.add_argument("--test", action="store_true", help="run the exported project's own tests")
    args = parser.parse_args()

    data = json.loads(args.spec.read_text(encoding="utf-8")) if args.spec else SAMPLE
    spec = ProjectSpec.model_validate(data)
    first, second = build_runtime_project(spec), build_runtime_project(spec)
    files = {f.path: f.content for f in first.files}
    deterministic = files == {f.path: f.content for f in second.files}
    mismatches = verify_manifest(files)
    print(
        f"valid={first.valid} files={len(files)} spec_hash={spec_hash(spec)[:16]}… "
        f"deterministic={deterministic} manifest_mismatches={mismatches}"
    )
    for error in first.errors:
        print("  error:", error.message)
    for warning in first.warnings:
        print("  warning:", warning.message)

    shutil.rmtree(args.out, ignore_errors=True)
    for path, content in files.items():
        target = args.out / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8", newline="\n")
    print(f"wrote {args.out}")

    ok = first.valid and deterministic and not mismatches
    if args.test:
        done = subprocess.run(  # noqa: S603 — runs the project we just generated
            [sys.executable, "-I", "-m", "unittest", "discover", "-s", "tests", "-v"],
            cwd=args.out,
            capture_output=True,
            text=True,
            timeout=300,
            check=False,
        )
        print(done.stderr[-3000:])
        ok = ok and done.returncode == 0
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
