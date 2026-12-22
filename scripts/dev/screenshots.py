"""Take the README / docs screenshots from the real app with real data.

    bash scripts/dev/test.sh frontend          # build frontend/dist first
    .venv/Scripts/python.exe scripts/dev/screenshots.py [--out docs/assets/screenshots]
        [--base-url http://127.0.0.1:11434/v1] [--model qwen2.5:7b] [--port 8765] [--keep]

What it does:
  1. Starts the backend on a temporary database (local mode, serving frontend/dist).
  2. Creates real content through the API: a model connection (tested), agents from the
     four starter templates, a Document Assistant with this repository's README uploaded,
     chats and a run with real answers from the model, and Test Lab cases evaluated on the
     server.
  3. Drives Chromium (Playwright) through the Studio, including the Create flow with the
     model planner, and saves PNGs: the pipeline hero at 2x in light and dark, the other
     desktop screens at 1x, the phone (a chat and the navigation drawer) at 2x.

Needs: Playwright with Chromium in the venv (`uv pip install playwright` and
`python -m playwright install chromium`) and an OpenAI-compatible model server — by default
local Ollama with qwen2.5:7b (`ollama pull qwen2.5:7b`). Nothing is mocked: if the model fails, the script stops and
says why. Answers depend on the model, so re-running gives different text, and a Test Lab
case can fail; the screenshot then shows the failure.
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

DOC_AGENT = "Project docs assistant"
# Small local models often skip the document search when a question does not mention the
# documents, and on a follow-up turn they tend to answer from the conversation instead of
# searching again. So each document question opens its own chat and names the README; the
# follow-up only asks about the answer already given.
CHATS = [
    ["What does the README say about starting the web app?", "Thanks. Put that in one short sentence."],
    ["What does the README say about the MCP gateway?"],
]
RUN_INPUT = "According to the README, what does an exported project contain?"
TEST_CASES = [
    (
        "Finds the start command",
        "According to the README, which command starts the web app?",
        [
            {"type": "status_is", "status": "succeeded"},
            {"type": "output_contains", "value": "make start"},
            {"type": "cites_document", "filename": "README.md"},
        ],
    ),
    (
        "Answers from the documents",
        "According to the README, which models can my agents use?",
        [
            {"type": "status_is", "status": "succeeded"},
            {"type": "tool_used", "tool": "knowledge_search"},
            {"type": "cites_any"},
        ],
    ),
    (
        "Stays within budget",
        "According to the README, what is Matrix Builder?",
        [
            {"type": "status_is", "status": "succeeded"},
            {"type": "max_duration_ms", "value": 120_000},
            {"type": "max_total_tokens", "value": 12_000},
            {"type": "no_approval_requested"},
        ],
    ),
]
CREATE_PROMPT = (
    "Every morning, read the new support emails, sort them into billing, bugs and questions, "
    "and draft a short reply for each one that I can approve before it is sent."
)
DESKTOP = {"viewport": {"width": 1440, "height": 900}, "device_scale_factor": 1}
HERO = {"viewport": {"width": 1440, "height": 900}, "device_scale_factor": 2}
PHONE = {"viewport": {"width": 390, "height": 844}, "device_scale_factor": 2, "is_mobile": True, "has_touch": True}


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

    print("· agents from the starter templates")
    for template in ("research-assistant", "data-analyst", "customer-support-assistant"):
        check(api.post("/api/v1/agents", json={"template_id": template, "connection_id": conn["id"], "model": model}))

    print("· document assistant + README")
    doc = check(
        api.post(
            "/api/v1/agents",
            json={"template_id": "document-assistant", "name": DOC_AGENT, "connection_id": conn["id"], "model": model},
        )
    )
    with open(ROOT / "README.md", "rb") as fh:
        check(api.post(f"/api/v1/agents/{doc['id']}/knowledge", files={"file": ("README.md", fh, "text/markdown")}))

    conversations = []
    for messages in CHATS:
        conversation = None
        for message in messages:
            print(f"· chat: {message}")
            run = check(
                api.post(f"/api/v1/agents/{doc['id']}/chat", json={"message": message, "conversation_id": conversation})
            )
            conversation = run["conversation_id"]
            done = wait_run(api, run["id"])
            print(f"  {done['status']} in {done['duration_ms']} ms, {len(done['citations'])} citations")
            if done["status"] != "succeeded":
                sys.exit(f"chat run failed: {done.get('error')}")
        conversations.append(conversation)

    print("· test lab")
    for name, text, assertions in TEST_CASES:
        case = check(
            api.post(
                f"/api/v1/agents/{doc['id']}/test-cases", json={"name": name, "input": text, "assertions": assertions}
            )
        )
        run = check(api.post(f"/api/v1/agents/{doc['id']}/test-cases/{case['id']}/runs", json={"dry_run": False}))
        done = wait_run(api, run["id"])
        verdict = check(
            api.post(f"/api/v1/agents/{doc['id']}/test-cases/{case['id']}/evaluate", json={"run_id": done["id"]})
        )
        total = verdict["passed_count"] + verdict["failed_count"]
        print(f"  {'passed' if verdict['passed'] else 'FAILED'} {verdict['passed_count']}/{total} — {name}")

    print(f"· run: {RUN_INPUT}")
    run = check(api.post(f"/api/v1/agents/{doc['id']}/runs", json={"input": RUN_INPUT}))
    done = wait_run(api, run["id"])
    print(f"  {done['status']} in {done['duration_ms']} ms, usage {done.get('usage')}")
    if done["status"] != "succeeded":
        sys.exit(f"run failed: {done.get('error')}")
    return {"connection": conn, "doc": doc, "run": done["id"], "conversations": conversations}


def shoot(origin: str, out: Path, data: dict, model: str) -> None:
    from playwright.sync_api import Page, sync_playwright

    out.mkdir(parents=True, exist_ok=True)
    doc_id = data["doc"]["id"]

    with sync_playwright() as pw:
        browser = pw.chromium.launch()

        def open_page(theme: str, size: dict) -> Page:
            context = browser.new_context(**size, color_scheme=theme)
            context.add_init_script(
                f"localStorage.setItem('ag.theme', '{theme}'); localStorage.setItem('ag.developer_mode', '0');"
            )
            page = context.new_page()
            page.set_default_timeout(30_000)
            return page

        def save(page: Page, name: str) -> None:
            page.mouse.move(0, 0)  # no hover effects in the picture
            page.wait_for_timeout(600)  # let fonts and transitions settle
            page.screenshot(path=str(out / f"{name}.png"))
            print(f"  saved {name}.png")

        def visit(page: Page, path: str, ready: str) -> None:
            page.goto(origin + path)
            page.get_by_text(ready, exact=False).first.wait_for()

        def pipeline(page: Page, name: str) -> None:
            visit(page, f"/pipeline/{doc_id}", "No problems found")
            page.locator(".pl-node-head").first.wait_for()
            save(page, name)

        print("· screens")
        page = open_page("light", DESKTOP)

        visit(page, "/create", "What would you like to build?")
        page.fill("#prompt", CREATE_PROMPT)
        # The model choice folds into a "Model: …" chip: open it to choose, then fold it
        # again so the picture shows the page as people first see it.
        chip = page.get_by_role("button", name=re.compile(r"^Model:"))
        if chip.get_attribute("aria-expanded") == "false":
            chip.click()
        page.select_option("#mp-connection", data["connection"]["id"])
        page.locator("#mp-model").wait_for()
        if page.locator("select#mp-model").count():
            page.select_option("select#mp-model", model)
        else:
            page.fill("#mp-model", model)
        if chip.get_attribute("aria-expanded") == "true":
            chip.click()
        save(page, "create")

        page.get_by_role("button", name=re.compile("Create agent")).click()
        page.get_by_role("heading", name="Review your agent").wait_for(timeout=600_000)
        page.get_by_role("button", name="Approve and create").wait_for()
        save(page, "review")
        page.get_by_role("button", name="Approve and create").click()
        page.wait_for_url(re.compile(r".*/projects/[^/]+"), timeout=60_000)

        visit(page, "/projects", DOC_AGENT)
        save(page, "projects")

        visit(page, f"/projects/{doc_id}", "Next steps")
        save(page, "overview")

        pipeline(open_page("light", HERO), "pipeline")

        visit(page, f"/projects/{doc_id}/chat", "New chat")
        page.locator(".ag-chat-list button", has_text=CHATS[0][0]).first.click()
        page.locator(".ag-answer").nth(len(CHATS[0]) - 1).wait_for()
        save(page, "chat")

        visit(page, f"/projects/{doc_id}/knowledge", "README.md")
        save(page, "knowledge")
        visit(page, f"/projects/{doc_id}/tools", "What this agent is allowed to do")
        save(page, "tools")

        visit(page, f"/run/{doc_id}?run={data['run']}", "Trace")
        page.get_by_text("Summary", exact=True).first.wait_for()
        save(page, "run")

        visit(page, f"/test/{doc_id}", "Saved cases")
        page.get_by_text(re.compile(r"(Passed|Failed) \d+/\d+")).first.wait_for()
        save(page, "test-lab")

        visit(page, "/history", "Every run of your agents")
        page.locator("table").wait_for()
        save(page, "history")

        visit(page, f"/export/{doc_id}", "Unzip and follow README.md")
        save(page, "export")

        visit(page, "/marketplace", "Use this template")
        save(page, "marketplace")

        visit(page, "/settings/models", "Model connections")
        page.get_by_text("Tested", exact=False).first.wait_for()
        save(page, "settings-models")

        pipeline(open_page("dark", HERO), "pipeline-dark")

        # Phones pick conversations from the agent menu; open the latest one by its link.
        phone = open_page("light", PHONE)
        phone.goto(f"{origin}/projects/{doc_id}/chat?c={data['conversations'][-1]}")
        phone.locator(".ag-answer").first.wait_for()
        save(phone, "mobile-chat")

        # The navigation drawer, opened from the menu button over the same chat.
        phone.get_by_role("button", name="Open navigation").click()
        phone.locator("#ag-drawer").wait_for()
        save(phone, "mobile-drawer")
        browser.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, default=ROOT / "docs" / "assets" / "screenshots")
    parser.add_argument("--base-url", default="http://127.0.0.1:11434/v1")
    parser.add_argument("--model", default="qwen2.5:7b")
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
