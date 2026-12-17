#!/usr/bin/env bash
# Regenerate the web app's API types from the backend's OpenAPI document.
#
#   scripts/dev/gen-api-types.sh
#
# 1. backend/app/openapi.py writes frontend/openapi.json (UTF-8).
# 2. openapi-typescript turns it into frontend/src/api/schema.ts.
# Run it after changing any backend request/response model, and commit both files.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

(cd "$ROOT/backend" && AG_ENV=dev "$PY" -m app.openapi > "$ROOT/frontend/openapi.json")
echo "wrote frontend/openapi.json"
run_node_tool npx "cd frontend && npx openapi-typescript openapi.json -o src/api/schema.ts"
