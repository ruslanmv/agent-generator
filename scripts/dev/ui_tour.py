"""Screenshot the main screens and the navigation menu, at several widths and themes.

    .venv/Scripts/python.exe scripts/dev/ui_tour.py --out <dir>
        [--base http://127.0.0.1:4190] [--widths 390 1440] [--themes light dark]
        [--screens projects create agent chat nav run settings]

Start the platform first (run_platform.py, local sign-in mode). The agent and conversation
shown are found on the server (see _studio_targets.py); nothing is created or sent. Use it
for before/after comparisons of a UI change.

Writes ``<out>/<width>-<theme>-<screen>.png``. Widths under 768 are phones (touch, 2x);
the phone height is 844, or 568 at 320 px.
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.request
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _studio_targets import discover  # noqa: E402

SCREENS = ["projects", "create", "agent", "chat", "nav", "run", "settings"]


def chat_target(base: str, fallback: str | None) -> tuple[str | None, str | None]:
    """The agent and conversation of the newest succeeded chat run, if there is one."""
    with urllib.request.urlopen(base + "/api/v1/runs", timeout=10) as reply:
        runs = json.load(reply)
    for run in runs:
        if run.get("status") == "succeeded" and run.get("conversation_id"):
            return run["agent_id"], run["conversation_id"]
    return fallback, None


def open_menu(page: Page) -> bool:
    """Open the phone navigation: the drawer if the app has one, else the More sheet."""
    for name in ("Open navigation", "More"):
        button = page.get_by_role("button", name=name, exact=True)
        if button.count() and button.first.is_visible():
            button.first.click()
            page.wait_for_timeout(450)
            return True
    return False


def open_conversation(page: Page, conversation: str | None) -> None:
    """Open the conversation unless the address already did (``?c=``, where supported)."""
    if not conversation or page.locator(".ag-bubble-user").count():
        return
    picker = page.locator("select[aria-label='Chats']")
    if picker.count() and picker.first.is_visible():
        picker.first.select_option(conversation)
        return
    item = page.locator(".ag-chat-list button").nth(1)
    if item.count():
        item.click()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:4190")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--widths", type=int, nargs="+", default=[390, 1440])
    parser.add_argument("--themes", nargs="+", default=["light", "dark"])
    parser.add_argument("--screens", nargs="+", default=SCREENS, choices=SCREENS)
    args = parser.parse_args()
    base = args.base.rstrip("/")
    args.out.mkdir(parents=True, exist_ok=True)

    targets = discover(base)
    chat_agent, conversation = chat_target(base, targets.agent)
    paths = {
        "projects": "/projects",
        "create": "/create",
        "agent": f"/projects/{targets.agent}" if targets.agent else None,
        "chat": (
            f"/projects/{chat_agent}/chat?c={conversation}"
            if conversation
            else f"/projects/{chat_agent}/chat"
        )
        if chat_agent
        else None,
        "nav": f"/projects/{chat_agent}/chat" if chat_agent else "/projects",
        "run": f"/run/{targets.agent}" if targets.agent else None,
        "settings": "/settings",
    }
    written: list[str] = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for width in args.widths:
            phone = width < 768
            height = 568 if width <= 320 else 844 if phone else 900
            for theme in args.themes:
                ctx = browser.new_context(
                    viewport={"width": width, "height": height},
                    device_scale_factor=2 if phone else 1,
                    is_mobile=phone,
                    has_touch=phone,
                    color_scheme="dark" if theme == "dark" else "light",
                )
                ctx.add_init_script(f"localStorage.setItem('ag.theme', {json.dumps(theme)})")
                page = ctx.new_page()
                for screen in args.screens:
                    path = paths[screen]
                    if path is None:
                        print(f"skipped {screen}: the server has nothing to show")
                        continue
                    if screen == "nav" and not phone:
                        continue
                    page.goto(base + path)
                    page.wait_for_load_state("networkidle")
                    page.wait_for_timeout(700)
                    if screen == "chat":
                        open_conversation(page, conversation)
                        page.wait_for_timeout(900)
                    if screen == "nav" and not open_menu(page):
                        print(f"skipped nav at {width}: no menu button")
                        continue
                    name = f"{width}-{theme}-{screen}.png"
                    page.screenshot(path=str(args.out / name))
                    written.append(name)
                ctx.close()
        browser.close()
    for name in written:
        print(args.out / name)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
