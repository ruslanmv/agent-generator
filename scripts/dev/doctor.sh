#!/usr/bin/env bash
# Show which development tools are available, here and (on Windows) inside WSL.
#
#   scripts/dev/doctor.sh
set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

echo "repository: $ROOT"
echo "python:     $PY ($("$PY" --version 2>&1))"
"$PY" - <<'EOF'
import importlib.util as u
for name in ("agent_generator", "app", "langgraph", "pypdf", "playwright"):
    print(f"  {name:16} {'installed' if u.find_spec(name) else 'missing'}")
EOF

echo "tools on this shell:"
for tool in node npm docker make uv git ollama; do
  printf '  %-8s %s\n' "$tool" "$(command -v "$tool" || echo '-')"
done

if [ "$IS_WINDOWS" = 1 ] && command -v wsl.exe >/dev/null 2>&1; then
  echo "tools inside WSL (${AG_WSL_DISTRO:-Ubuntu-22.04}):"
  "$DEV/wsl.sh" 'for t in node npm docker make python3 uv; do printf "  %-8s %s\n" "$t" "$(command -v $t || echo -)"; done; node --version 2>/dev/null | sed "s/^/  node /"'
fi

printf 'local Ollama (127.0.0.1:11434): '
"$PY" - <<'EOF'
import json, urllib.request
try:
    with urllib.request.urlopen("http://127.0.0.1:11434/v1/models", timeout=3) as r:
        print(", ".join(m["id"] for m in json.load(r).get("data", [])) or "running, no models")
except Exception as exc:  # noqa: BLE001
    print(f"not reachable ({exc.__class__.__name__})")
EOF
