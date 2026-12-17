"""Start what the browser end-to-end tests need, and keep it running.

    python e2e/web/serve.py [--port 4180] [--model-port 9911]

* the scripted model server — a TEST DOUBLE that answers deterministically
  (agent_generator.testing.scripted_model; model id ``scripted-test-model``);
* the real backend on a temporary SQLite database, in local mode, serving the built web app
  from frontend/dist (build it first: ``npm --prefix frontend run build``).

The tests then use the app like a person would: add the test double as a model connection,
create agents, chat, upload documents. Everything except the model is the real product.
"""

from __future__ import annotations

import argparse
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def wait_for(url: str, procs: list[subprocess.Popen[bytes]], seconds: float = 90) -> None:
    deadline = time.time() + seconds
    while time.time() < deadline:
        for proc in procs:
            if proc.poll() is not None:
                sys.exit(f"a server exited early (code {proc.returncode})")
        try:
            with urllib.request.urlopen(url, timeout=2) as response:  # noqa: S310 - local URL
                if response.status == 200:
                    return
        except OSError:
            pass
        time.sleep(0.5)
    sys.exit(f"{url} did not answer within {seconds} s")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=int(os.environ.get("E2E_WEB_PORT", 4180)))
    parser.add_argument("--model-port", type=int, default=9911)
    args = parser.parse_args()

    dist = ROOT / "frontend" / "dist"
    if not (dist / "index.html").is_file():
        sys.exit("frontend/dist is missing: run `npm --prefix frontend run build` first")

    from cryptography.fernet import Fernet

    workdir = Path(tempfile.mkdtemp(prefix="ag-e2e-"))
    env = dict(os.environ)
    env.update(
        {
            "AG_ENV": "dev",
            "AG_AUTH_MODE": "local",
            "AG_DATABASE_URL": f"sqlite+aiosqlite:///{(workdir / 'app.db').as_posix()}",
            "AG_DATA_DIR": str(workdir / "data"),
            "AG_SECRETS_KEY": Fernet.generate_key().decode(),
            "AG_SPA_DIR": str(dist),
            "AG_PUBLIC_URL": f"http://127.0.0.1:{args.port}",
            "AG_PRODUCT_ANALYTICS": "false",
            "AG_RATE_LIMIT_RUNS_PER_MINUTE": "1000",
            "AG_RATE_LIMIT_PLAN_PER_MINUTE": "1000",
            # Local mode has one user; parallel test workers all run as that user.
            "AG_MAX_CONCURRENT_RUNS_PER_USER": "8",
            "AG_MAX_QUEUED_RUNS_PER_USER": "50",
        }
    )
    py = sys.executable
    model = subprocess.Popen(
        [py, "-m", "agent_generator.testing.scripted_model", "--port", str(args.model_port)], env=env
    )
    backend = subprocess.Popen(
        [py, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(args.port)],
        cwd=ROOT / "backend",
        env=env,
    )
    procs = [model, backend]

    def cleanup() -> None:
        for proc in procs:
            if proc.poll() is None:
                proc.terminate()
        for proc in procs:
            try:
                proc.wait(timeout=15)
            except subprocess.TimeoutExpired:
                proc.kill()
        shutil.rmtree(workdir, ignore_errors=True)

    def on_signal(*_args: object) -> None:
        cleanup()
        sys.exit(0)

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)
    try:
        wait_for(f"http://127.0.0.1:{args.model_port}/v1/models", procs)
        wait_for(f"http://127.0.0.1:{args.port}/readyz", procs)
        print(f"e2e servers ready: app http://127.0.0.1:{args.port} · test-double model :{args.model_port}", flush=True)
        while all(proc.poll() is None for proc in procs):
            time.sleep(1)
        print("a server stopped unexpectedly", file=sys.stderr)
        return 1
    finally:
        cleanup()


if __name__ == "__main__":
    raise SystemExit(main())
