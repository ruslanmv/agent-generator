#!/usr/bin/env bash
# Run the test suites without make (make is not available on Windows).
#
#   scripts/dev/test.sh                 # engine + backend + frontend
#   scripts/dev/test.sh engine          # src/agent_generator (pytest)
#   scripts/dev/test.sh backend [args]  # backend/ (pytest), e.g. backend tests/test_ollabridge.py -x
#   scripts/dev/test.sh frontend        # type-check + unit tests (vitest) + production build
#   scripts/dev/test.sh hf              # Hugging Face Space smoke tests
#   scripts/dev/test.sh lint            # ruff (engine + backend)
#   scripts/dev/test.sh real-model      # runtime against a real model (AG_REAL_MODEL_URL, AG_REAL_MODEL)
#
# Exit code is non-zero if any selected suite fails. Skipped tests are reported by
# pytest as "skipped" — they are not passes.
set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

target="${1:-all}"
shift || true
status=0

engine() {
  echo "== engine tests =="
  (cd "$ROOT" && "$PY" -m pytest -q -rs -p no:cacheprovider "$@") || status=1
}

backend() {
  echo "== backend tests =="
  # backend/pyproject.toml already passes -q; a second -q would hide the summary line.
  (cd "$ROOT/backend" && "$PY" -m pytest -rs -p no:cacheprovider "$@" 2>&1 | quiet_logs) || status=1
}

frontend() {
  echo "== frontend type-check + unit tests + build =="
  run_node_tool npx "cd frontend && npx tsc -b --noEmit && npx vitest run && npx vite build" || status=1
}

hf() {
  echo "== HF Space tests =="
  (cd "$ROOT/hf" && PYTHONPATH=. "$PY" -m pytest tests -q -p no:cacheprovider "$@") || status=1
}

lint() {
  echo "== ruff (engine) =="
  (cd "$ROOT" && "$PY" -m ruff check src tests) || status=1
  echo "== ruff (backend) =="
  (cd "$ROOT/backend" && "$PY" -m ruff check . && "$PY" -m ruff format --check app tests) || status=1
}

case "$target" in
  engine) engine "$@" ;;
  backend) backend "$@" ;;
  frontend) frontend ;;
  hf) hf "$@" ;;
  lint) lint ;;
  real-model)
    echo "== real-model smoke test (skips if no model is reachable) =="
    (cd "$ROOT" && "$PY" -m pytest -m real_model tests/agent_runtime/test_real_model.py -v -p no:cacheprovider "$@") || status=1 ;;
  all) engine; backend; frontend ;;
  *) echo "unknown target: $target (engine|backend|frontend|hf|lint|real-model|all)" >&2; exit 2 ;;
esac
exit $status
