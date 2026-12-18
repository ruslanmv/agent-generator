"""Run the real platform (local sign-in mode) with the built web app, for manual testing.

    .venv/Scripts/python.exe scripts/dev/run_platform.py --data <dir> [--port 4190]

The database and data live in --data (kept after exit, so agents created there survive a
restart). No test double is started: model connections point at real servers.
Needs frontend/dist (`bash scripts/dev/wsl.sh "cd frontend && npm run build"`). The browser
checks (mobile_audit.py, mobile_touch.py, mobile_perf.py, desktop_check.py) default to
this port.
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=4190)
    parser.add_argument("--data", type=Path, required=True)
    args = parser.parse_args()
    data: Path = args.data.resolve()
    data.mkdir(parents=True, exist_ok=True)
    key_file = data / "secrets.key"
    if not key_file.exists():
        from cryptography.fernet import Fernet

        key_file.write_text(Fernet.generate_key().decode(), encoding="utf-8")
    env = dict(os.environ)
    env.update(
        {
            "AG_ENV": "dev",
            "AG_AUTH_MODE": "local",
            "AG_DATABASE_URL": f"sqlite+aiosqlite:///{(data / 'app.db').as_posix()}",
            "AG_DATA_DIR": str(data / "files"),
            "AG_SECRETS_KEY": key_file.read_text(encoding="utf-8").strip(),
            "AG_SPA_DIR": str(ROOT / "frontend" / "dist"),
            "AG_PUBLIC_URL": f"http://127.0.0.1:{args.port}",
            "AG_PRODUCT_ANALYTICS": "false",
            "AG_RATE_LIMIT_PLAN_PER_MINUTE": "100",
            "AG_RATE_LIMIT_RUNS_PER_MINUTE": "100",
        }
    )
    return subprocess.call(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(args.port)],
        cwd=ROOT / "backend",
        env=env,
    )


if __name__ == "__main__":
    raise SystemExit(main())
