"""Take the README / docs screenshots from the real app with real data.

    bash scripts/dev/test.sh frontend          # build frontend/dist first
    .venv/Scripts/python.exe scripts/dev/screenshots.py [--out docs/assets/screenshots]
        [--base-url http://127.0.0.1:11434/v1] [--model qwen2.5:3b] [--port 8765] [--keep]

What it does:
  1. Starts the backend on a temporary database (local mode, serving frontend/dist).
  2. Creates real content through the API: a model connection (tested), a Document Assistant
     with this repository's README uploaded, a chat with real answers from the model, and a
     Customer Support agent.
  3. Drives Chromium (Playwright) through the screens, including the Create flow with the
     model planner, and saves PNGs.

Needs: Playwright with Chromium in the venv (`uv pip install playwright` and
`python -m playwright install chromium`) and an OpenAI-compatible model server — by default
local Ollama with qwen2.5:3b. Nothing is mocked: if the model fails, the script stops and
says why. Answers depend on the model, so re-running gives different text.
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[2]
DIST = ROOT / "frontend" / "dist"
PY = sys.executable

# Small models (3B) often skip the document search when a question does not mention the
# documents; questions that name the document get a searched, cited answer.
DOC_QUESTIONS = [
    "What does the README say about starting the web app?",
    "According to the README, which models can my agents use?",
]
CREATE_PROMPT = (
    "Every morning, read the new support emails, sort them into billing, bugs and questions, "
    "and draft a short reply for each one that I can approve before it is sent."
)


def free_port(preferred: int) -> int:
    with socket.socket() as s:
        if s.connect_ex(("127.0.0.1", preferred)) != 0:
            return preferred
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def start_backend(port: int, workdir: Path) -> subprocess.Popen[bytes]:
    from cryptography.fernet import Fernet

    env = dict(os.environ)
    env.update(
        {
            "AG_ENV": "dev",
            "AG_AUTH_MODE": "local",
            "AG_DATABASE_URL": f"sqlite+aiosqlite:///{(workdir / 'app.db').as_posix()}",
            "AG_DATA_DIR": str(workdir / "data"),
            "AG_SECRETS_KEY": Fernet.generate_key().decode(),
            "AG_SPA_DIR": str(DIST),
            "AG_PUBLIC_URL": f"http://127.0.0.1:{port}",
            "AG_PRODUCT_ANALYTICS": "false",
            "AG_LOG_LEVEL": "WARNING",
        }
    )
    log = open(workdir / "backend.log", "wb")  # noqa: SIM115 - closed when the process ends
    cmd = [PY, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port)]
    return subprocess.Popen(cmd, cwd=ROOT / "backend", env=env, stdout=log, stderr=subprocess.STDOUT)


def wait_ready(api: httpx.Client, proc: subprocess.Popen[bytes], workdir: Path) -> None:
    deadline = time.time() + 90
    while time.time() < deadline:
        if proc.poll() is not None:
            sys.exit(f"backend exited:\n{(workdir / 'backend.log').read_text(errors='replace')[-3000:]}")
        try:
            if api.get("/readyz").status_code == 200:
                return
        except httpx.HTTPError:
            pass
        time.sleep(0.5)
    sys.exit("backend did not become ready in 90 s")


def check(response: httpx.Response) -> dict:
    if response.status_code >= 400:
        sys.exit(
            f"{response.request.method} {response.request.url.path} -> {response.status_code}: {response.text[:800]}"
        )
    return response.json() if response.content else {}


def wait_run(api: httpx.Client, run_id: str, timeout: float = 600) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        run = check(api.get(f"/api/v1/runs/{run_id}"))
        if run["status"] in ("succeeded", "failed", "cancelled", "timed_out"):
            return run
        time.sleep(1)
    sys.exit(f"run {run_id} did not finish in {timeout} s")


def seed(api: httpx.Client, base_url: str, model: str) -> dict:
    print("· model connection")
    conn = check(
        api.post(
            "/api/v1/providers",
            json={"name": "Ollama on this computer", "kind": "local", "base_url": base_url, "default_model": model},
        )
    )
    diag = check(api.post("/api/v1/providers/test", json={"connection_id": conn["id"], "model": model}))
    print("  diagnostics:", ", ".join(f"{c['id']}={c['status']}" for c in diag["checks"]))
    if not diag["ok"]:
        sys.exit("the model connection does not work; fix it before taking screenshots")

    print("· document assistant + README")
    doc = check(
        api.post(
            "/api/v1/agents",
            json={
                "template_id": "document-assistant",
                "name": "Project docs assistant",
                "connection_id": conn["id"],
                "model": model,
            },
        )
    )
    with open(ROOT / "README.md", "rb") as fh:
        check(api.post(f"/api/v1/agents/{doc['id']}/knowledge", files={"file": ("README.md", fh, "text/markdown")}))

    conversation = None
    run_ids = []
    for question in DOC_QUESTIONS:
        print(f"· chat: {question}")
        run = check(
            api.post(f"/api/v1/agents/{doc['id']}/chat", json={"message": question, "conversation_id": conversation})
        )
        conversation = run["conversation_id"]
        done = wait_run(api, run["id"])
        print(f"  {done['status']} in {done['duration_ms']} ms, {len(done['citations'])} citations")
        if done["status"] != "succeeded":
            sys.exit(f"chat run failed: {done.get('error')}")
        run_ids.append(done["id"])

    print("· customer support agent")
    check(
        api.post(
            "/api/v1/agents",
            json={"template_id": "customer-support-assistant", "connection_id": conn["id"], "model": model},
        )
    )
    return {"connection": conn, "doc": doc, "runs": run_ids}


def shoot(origin: str, out: Path, data: dict, model: str) -> None:
    from playwright.sync_api import sync_playwright

    out.mkdir(parents=True, exist_ok=True)
    doc_id = data["doc"]["id"]

    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        page.set_default_timeout(30_000)

        def save(name: str) -> None:
            page.wait_for_timeout(400)  # let fonts and transitions settle
            page.screenshot(path=str(out / f"{name}.png"))
            print(f"  saved {name}.png")

        def visit(path: str, ready: str) -> None:
            page.goto(origin + path)
            page.get_by_text(ready, exact=False).first.wait_for()

        print("· screens")
        visit("/create", "What would you like to automate?")
        page.fill("#prompt", CREATE_PROMPT)
        page.select_option("#mp-connection", data["connection"]["id"])
        page.locator("#mp-model").wait_for()
        if page.locator("select#mp-model").count():
            page.select_option("select#mp-model", model)
        else:
            page.fill("#mp-model", model)
        save("create")

        page.get_by_role("button", name="Draft my agent").click()
        page.get_by_role("button", name="Create agent").wait_for(timeout=600_000)
        save("review")
        page.get_by_role("button", name="Create agent").click()
        page.wait_for_url(re.compile(r".*/agents/[^/]+(/chat)?$"), timeout=60_000)

        visit("/agents", "My Agents")
        page.get_by_text("Project docs assistant").first.wait_for()
        save("agents")

        visit(f"/agents/{doc_id}/chat", "New chat")
        page.locator(".ag-chat-list button", has_text=DOC_QUESTIONS[0]).first.click()
        page.locator(".ag-answer").nth(len(DOC_QUESTIONS) - 1).wait_for()
        save("chat")

        visit(f"/agents/{doc_id}/knowledge", "README.md")
        save("knowledge")
        visit(f"/agents/{doc_id}/tools", "What this agent is allowed to do")
        save("tools")
        visit(f"/agents/{doc_id}/workflow", "How it works")
        save("workflow")

        visit("/activity", "Activity")
        page.locator("table").wait_for()
        save("activity")
        visit(f"/activity/{data['runs'][0]}", "Answer")
        save("run")

        visit("/templates", "Templates")
        page.get_by_text("Use this template").first.wait_for()
        save("templates")
        visit("/settings/models", "Model connections")
        page.get_by_text("Tested").first.wait_for()
        save("settings-models")

        mobile = browser.new_page(
            viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True
        )
        page = mobile
        page.goto(f"{origin}/agents/{doc_id}/chat")
        chats = page.locator('select[aria-label="Chats"]')
        chats.wait_for()
        page.wait_for_function("document.querySelector('select[aria-label=Chats]').options.length > 1")
        chats.select_option(index=1)
        page.locator(".ag-answer").first.wait_for()
        save("mobile-chat")
        browser.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, default=ROOT / "docs" / "assets" / "screenshots")
    parser.add_argument("--base-url", default="http://127.0.0.1:11434/v1")
    parser.add_argument("--model", default="qwen2.5:3b")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--keep", action="store_true", help="keep the server running afterwards")
    args = parser.parse_args()

    if not (DIST / "index.html").is_file():
        sys.exit("frontend/dist is missing: run `bash scripts/dev/test.sh frontend` first")

    port = free_port(args.port)
    origin = f"http://127.0.0.1:{port}"
    workdir = Path(tempfile.mkdtemp(prefix="ag-shots-"))
    proc = start_backend(port, workdir)
    try:
        with httpx.Client(base_url=origin, timeout=600) as api:
            wait_ready(api, proc, workdir)
            data = seed(api, args.base_url, args.model)
        shoot(origin, args.out, data, args.model)
        if args.keep:
            print(f"server running at {origin} (Ctrl+C to stop)")
            proc.wait()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.kill()
        shutil.rmtree(workdir, ignore_errors=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
