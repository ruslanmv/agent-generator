#!/usr/bin/env bash
# Build the Hugging Face Space image from the WORKING TREE and run hf/smoke.sh on it.
#
#   bash scripts/dev/hf-smoke.sh
#
# CI (and `make hf-test`) stage the committed HEAD with hf/stage.sh. This helper stages
# what a commit of the working tree would contain instead: the same paths, tracked and
# new files, never ignored ones (.env, node_modules, dist), with git's line endings
# (LF), so a change can be smoke-tested before it is committed. A temporary index is
# used; your staging area is not touched. Nothing is pushed or deployed.
# On Windows, staging runs here and Docker runs inside WSL (scripts/dev/wsl.sh).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
IMAGE="${HF_IMAGE:-agent-generator-hf:worktree}"
PATHS=(pyproject.toml README.md LICENSE src frontend backend/app backend/pyproject.toml
  backend/README.md hf/Dockerfile hf/serve.py hf/README.md hf/smoke.sh)

cd "$ROOT"
stage="$ROOT/.hf-stage"   # inside the repository so WSL can reach it; git-ignored
rm -rf "$stage"
mkdir -p "$stage/source"
trap 'rm -rf "$stage"' EXIT

index="$(mktemp)"
cp "$(git rev-parse --git-path index)" "$index"
GIT_INDEX_FILE="$index" git -c core.safecrlf=false add -A -- "${PATHS[@]}"
tree="$(GIT_INDEX_FILE="$index" git write-tree)"
rm -f "$index"
git archive "$tree" -- "${PATHS[@]}" | tar -xf - -C "$stage/source"
cp "$stage/source/hf/Dockerfile" "$stage/Dockerfile"
cp "$stage/source/hf/README.md" "$stage/README.md"
printf 'worktree-%s\n' "$(git rev-parse --short HEAD)" > "$stage/SOURCE_COMMIT"

run() {
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*) bash "$HERE/wsl.sh" "$*" ;;
    *) bash -c "$*" ;;
  esac
}

echo "building $IMAGE from the working tree…"
run "docker build -q -t '$IMAGE' .hf-stage >/dev/null && echo 'built $IMAGE' && bash .hf-stage/source/hf/smoke.sh '$IMAGE'"
