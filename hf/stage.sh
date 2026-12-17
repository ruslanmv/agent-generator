#!/usr/bin/env bash
# Stage committed files from the exact checkout; exclude untracked .env and caches.
set -euo pipefail
stage="${1:?Usage: bash hf/stage.sh /new/empty/stage-directory}"
mkdir -p "$stage"
if [ -n "$(ls -A "$stage")" ]; then
  echo "Stage directory must be empty" >&2
  exit 1
fi
mkdir "$stage/source"
git archive HEAD pyproject.toml README.md LICENSE src frontend \
  backend/app backend/pyproject.toml backend/README.md hf/Dockerfile hf/serve.py hf/guest.py hf/README.md \
  | tar -xf - -C "$stage/source"
cp "$stage/source/hf/Dockerfile" "$stage/Dockerfile"
cp "$stage/source/hf/README.md" "$stage/README.md"
printf '%s\n' "$(git rev-parse HEAD)" > "$stage/SOURCE_COMMIT"
