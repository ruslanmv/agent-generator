# Shared helpers for scripts/dev/*.sh — source it, do not run it.
# Sets ROOT (repository root), PY (the project's Python) and IS_WINDOWS.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEV="$ROOT/scripts/dev"

case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*) IS_WINDOWS=1 ;;
  *) IS_WINDOWS=0 ;;
esac

# The project virtualenv (create it with: uv venv .venv --python 3.11 && uv pip install -e ".[dev]" -e "./backend[dev]").
if [ -x "$ROOT/.venv/Scripts/python.exe" ]; then
  PY="$ROOT/.venv/Scripts/python.exe"
elif [ -x "$ROOT/.venv/bin/python" ]; then
  PY="$ROOT/.venv/bin/python"
else
  PY="${PYTHON:-python3}"
fi

# Run a shell command that needs TOOL (npm, npx, docker…) from the repository root:
# directly where TOOL is installed, otherwise through WSL.
#   run_node_tool npx "cd frontend && npx tsc -b --noEmit"
run_node_tool() {
  local tool="$1"
  shift
  if command -v "$tool" >/dev/null 2>&1; then
    (cd "$ROOT" && bash -lc "$*")
  elif [ "$IS_WINDOWS" = 1 ]; then
    "$DEV/wsl.sh" "$*"
  else
    echo "error: '$tool' is not installed" >&2
    return 127
  fi
}

# Hide the per-request access-log lines the backend prints during tests.
quiet_logs() {
  grep -a -v -e "http.request" -e "^$" -e " \[info " -e " \[warning " -e " \[error " || true
}
