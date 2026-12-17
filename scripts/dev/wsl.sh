#!/usr/bin/env bash
# Run a command in this repository's root, inside WSL when on Windows.
#
# On Windows the Python tools live in .venv, but node/npm/docker/make are only
# installed inside WSL. This wrapper runs the command there, in the same folder:
#
#   scripts/dev/wsl.sh npm --version
#   scripts/dev/wsl.sh "cd frontend && npm run build"
#   scripts/dev/wsl.sh bash scripts/dev/frontend-check.sh
#
# On Linux/macOS it simply runs the command in the repository root.
# Choose the WSL distribution with AG_WSL_DISTRO (default: Ubuntu-22.04).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

if [ $# -eq 0 ]; then
  echo "usage: scripts/dev/wsl.sh <command> [args…]" >&2
  exit 2
fi

case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*)
    WIN_ROOT="$(cd "$ROOT" && pwd -W)"                        # C:/workspace/agent-generator
    DRIVE="$(printf '%s' "${WIN_ROOT:0:1}" | tr '[:upper:]' '[:lower:]')"
    WSL_ROOT="/mnt/${DRIVE}${WIN_ROOT:2}"                      # /mnt/c/workspace/agent-generator
    DISTRO="${AG_WSL_DISTRO:-Ubuntu-22.04}"
    # wsl.exe output can contain NUL bytes; strip them. pipefail keeps the exit code.
    MSYS_NO_PATHCONV=1 wsl.exe -d "$DISTRO" -e bash -lc "cd '$WSL_ROOT' && $*" | tr -d '\0'
    ;;
  *)
    cd "$ROOT"
    bash -lc "$*"
    ;;
esac
