"""Command line for an exported agent.

python -m <package> run "your question"
python -m <package> chat
python -m <package> ingest ./docs/handbook.pdf ./data/sales.csv
python -m <package> info
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
from pathlib import Path
from typing import Any

from . import RUNTIME_VERSION
from .config import model_settings, resolve_environment
from .events import CallbackSink
from .executor import RunError
from .knowledge import (
    SUPPORTED_EXTENSIONS,
    Chunk,
    IngestError,
    KnowledgeIndex,
    chunk_segments,
    extension_of,
    extract_segments,
)
from .llm import LLMError
from .runner import load_spec, run_agent
from .tools import required_credentials

KNOWLEDGE_DIR = Path("knowledge")
INDEX_PATH = KNOWLEDGE_DIR / "index.json"
FILES_DIR = KNOWLEDGE_DIR / "files"


def _printer(verbose: bool) -> CallbackSink:
    def handle(event: dict[str, Any]) -> None:
        kind = event["type"]
        if kind == "token":
            sys.stdout.write(event["text"])
            sys.stdout.flush()
        elif kind == "message":
            sys.stdout.write("\n")
        elif kind == "tool_call":
            print(
                f"\n  → {event['tool']} {json.dumps(event['arguments'], ensure_ascii=False)}",
                file=sys.stderr,
            )
        elif kind == "tool_result" and (verbose or not event["ok"]):
            mark = "ok" if event["ok"] else event.get("outcome", "error")
            print(f"  ← {event['tool']} [{mark}] {event['output'][:300]}", file=sys.stderr)
        elif kind == "notice":
            print(f"\n  ! {event['message']}", file=sys.stderr)
        elif kind == "task_started" and verbose:
            print(f"\n[{event['task_id']}] {event['role']}", file=sys.stderr)

    return CallbackSink(handle)


def _ask_approval(request: dict[str, Any]) -> tuple[bool, str]:
    if not sys.stdin.isatty():
        return False, "No interactive terminal to approve the action."
    print(f"\nThe agent wants to run '{request['tool']}' with:", file=sys.stderr)
    print(json.dumps(request["arguments"], indent=2, ensure_ascii=False), file=sys.stderr)
    answer = input("Allow this? [y/N] ").strip().lower()
    return answer in ("y", "yes"), ""


def _execute(
    spec: dict[str, Any], text: str, history: list[dict[str, str]], verbose: bool
) -> dict[str, Any]:
    env = resolve_environment()
    client = model_settings(spec, env).client()
    knowledge = KnowledgeIndex.load(INDEX_PATH) if INDEX_PATH.exists() else None
    tool_env = {name: env[name] for name in required_credentials(spec) if env.get(name)}
    for passthrough in ("AGENT_ALLOW_PRIVATE_NETWORK",):
        if env.get(passthrough):
            tool_env[passthrough] = env[passthrough]
    return run_agent(
        spec,
        text,
        client=client,
        sink=_printer(verbose),
        history=history,
        knowledge=knowledge,
        files_dir=FILES_DIR if FILES_DIR.is_dir() else None,
        approvals=_ask_approval,
        env=tool_env,
    )


def _print_sources(result: dict[str, Any]) -> None:
    cited = [c for c in result.get("citations", []) if c.get("cited")]
    if cited:
        print("\nSources:")
        for c in cited:
            where = f" ({c['locator']})" if c.get("locator") else ""
            print(f"  [{c['n']}] {c['title']}{where}")


def cmd_run(args: argparse.Namespace, spec: dict[str, Any]) -> int:
    text = " ".join(args.input).strip() or sys.stdin.read().strip()
    result = _execute(spec, text, [], args.verbose)
    _print_sources(result)
    return 0


def cmd_chat(args: argparse.Namespace, spec: dict[str, Any]) -> int:
    print(f"{spec.get('name', 'agent')} — type your message, or 'exit' to quit.")
    history: list[dict[str, str]] = []
    while True:
        try:
            text = input("\nyou> ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            return 0
        if text.lower() in ("exit", "quit"):
            return 0
        if not text:
            continue
        try:
            result = _execute(spec, text, history, args.verbose)
        except (LLMError, RunError) as exc:
            print(f"\nerror [{exc.code}]: {exc.message}", file=sys.stderr)
            continue
        _print_sources(result)
        history += [
            {"role": "user", "content": text},
            {"role": "assistant", "content": result["output"]},
        ]


def cmd_ingest(args: argparse.Namespace, _spec: dict[str, Any]) -> int:
    existing = KnowledgeIndex.load(INDEX_PATH)
    chunks: list[Chunk] = list(existing.chunks)
    names = {c.document for c in chunks}
    paths: list[Path] = []
    for raw in args.paths:
        path = Path(raw)
        if path.is_dir():
            paths.extend(
                p for p in sorted(path.rglob("*")) if p.suffix.lower() in SUPPORTED_EXTENSIONS
            )
        else:
            paths.append(path)
    failed = 0
    for path in paths:
        if not path.is_file():
            print(f"skip  {path} (not a file)", file=sys.stderr)
            failed += 1
            continue
        name = path.name
        try:
            data = path.read_bytes()
            segments = extract_segments(name, data)
        except IngestError as exc:
            print(f"fail  {path}: {exc}", file=sys.stderr)
            failed += 1
            continue
        if name in names:
            chunks = [c for c in chunks if c.document != name]
        names.add(name)
        new = chunk_segments(
            segments,
            doc_id="doc-" + hashlib.sha256(name.encode("utf-8")).hexdigest()[:10],
            document=name,
        )
        chunks.extend(new)
        if extension_of(name) == ".csv":
            FILES_DIR.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, FILES_DIR / name)
        print(f"ok    {name}: {len(new)} passages")
    KnowledgeIndex(chunks).save(INDEX_PATH)
    print(f"Knowledge base: {len(names)} documents, {len(chunks)} passages → {INDEX_PATH}")
    return 1 if failed else 0


def cmd_info(_args: argparse.Namespace, spec: dict[str, Any]) -> int:
    print(f"name:        {spec.get('name')}")
    print(f"description: {spec.get('description')}")
    print(f"runtime:     {RUNTIME_VERSION}")
    llm = spec.get("llm") or {}
    print(f"model:       {llm.get('provider')} / {llm.get('model')}")
    print("agents:      " + ", ".join(a.get("id", "") for a in spec.get("agents", [])))
    print("tasks:       " + ", ".join(t.get("id", "") for t in spec.get("tasks", [])))
    print("tools:       " + (", ".join(t.get("id", "") for t in spec.get("tools", [])) or "none"))
    needs = required_credentials(spec)
    if needs:
        print("secrets:     " + ", ".join(needs))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="agent", description="Run this agent.")
    parser.add_argument("--spec", default=None, help="Path to agent.spec.json (default: bundled).")
    parser.add_argument("-v", "--verbose", action="store_true", help="Show tool results.")
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run", help="Run the agent once on an input.")
    run.add_argument("input", nargs="*", help="The request (or pipe it on stdin).")
    sub.add_parser("chat", help="Talk to the agent interactively.")
    ingest = sub.add_parser("ingest", help="Add documents to the knowledge base.")
    ingest.add_argument("paths", nargs="+", help="Files or folders (.txt .md .csv .pdf).")
    sub.add_parser("info", help="Show what this agent is.")
    args = parser.parse_args(argv)

    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="replace")
    try:
        spec = load_spec(args.spec)
        handler = {"run": cmd_run, "chat": cmd_chat, "ingest": cmd_ingest, "info": cmd_info}[
            args.command
        ]
        return handler(args, spec)
    except (LLMError, RunError) as exc:
        print(f"\nerror [{exc.code}]: {exc.message}", file=sys.stderr)
        return 1


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
