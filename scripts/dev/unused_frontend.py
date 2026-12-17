"""List frontend source files that nothing imports, starting from src/main.tsx.

    .venv/Scripts/python.exe scripts/dev/unused_frontend.py

Follows `import ... from '...'`, `export ... from '...'` and `import('...')` for `@/` and
relative paths. Prints unreachable .ts/.tsx/.css files under frontend/src. Review the list
before deleting anything: files loaded another way (for example by a test) show up too.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

SRC = Path(__file__).resolve().parents[2] / "frontend" / "src"
ENTRY = SRC / "main.tsx"
PATTERN = re.compile(r"""(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]""")
EXTS = ("", ".ts", ".tsx", ".css", "/index.ts", "/index.tsx")


def resolve(spec: str, origin: Path) -> Path | None:
    if spec.startswith("@/"):
        base = SRC / spec[2:]
    elif spec.startswith("."):
        base = (origin.parent / spec).resolve()
    else:
        return None
    for ext in EXTS:
        candidate = Path(str(base) + ext)
        if candidate.is_file():
            return candidate
    return None


def main() -> int:
    seen: set[Path] = set()
    stack = [ENTRY]
    while stack:
        path = stack.pop()
        if path in seen:
            continue
        seen.add(path)
        if path.suffix not in (".ts", ".tsx"):
            continue
        for spec in PATTERN.findall(path.read_text(encoding="utf-8")):
            target = resolve(spec, path)
            if target is not None:
                stack.append(target)
    files = [p for p in SRC.rglob("*") if p.suffix in (".ts", ".tsx", ".css") and not p.name.endswith(".d.ts")]
    unused = sorted(p for p in files if p not in seen)
    for path in unused:
        print(path.relative_to(SRC).as_posix())
    print(f"# {len(unused)} unreachable of {len(files)} files", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
