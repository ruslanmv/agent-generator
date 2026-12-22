"""Browser check of the phone navigation drawer, the agent menu and the chat on a phone.

    .venv/Scripts/python.exe scripts/dev/mobile_nav_check.py --out <dir>
        [--base http://127.0.0.1:4190] [--send "a question"]

Needs the platform running (run_platform.py, local sign-in mode) with at least one agent
that can chat. Nothing is created; with --send, one real message is sent to the chat
agent's real model (no test double) to check streaming and the Stop button.

Checks: the drawer opens from "Open navigation", takes focus, keeps Tab inside, closes
with Escape, the backdrop, a swipe and a choice, gives focus back, locks the page scroll,
reaches every destination and fits a 320x568 screen; the agent menu lists the tabs and
conversations; drafts survive navigation and reloads and stay per conversation;
?c= deep links and Back switch conversations; the jump-to-latest button works; no page
scrolls sideways at phone widths; desktop has no drawer.
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.request
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: object = "") -> None:
    results.append((name, bool(ok), str(detail)))
    print(
        f"{'PASS' if ok else 'FAIL'} {name}" + (f"  [{detail}]" if detail != "" and not ok else "")
    )


def get(base: str, path: str) -> object:
    with urllib.request.urlopen(base + path, timeout=15) as reply:
        return json.load(reply)


def chat_agent(base: str) -> tuple[str, list[str], str | None]:
    """An agent that can chat, preferring one with conversations: its id, its conversation
    ids (newest first, as the API lists them) and its longest conversation, so the
    scrolling checks get a thread tall enough to scroll."""
    best: tuple[str, list[dict]] | None = None
    for agent in get(base, "/api/v1/agents"):  # type: ignore[union-attr]
        if not (agent["runnable"] and agent["connection_id"]):
            continue
        convos = list(get(base, f"/api/v1/agents/{agent['id']}/conversations"))  # type: ignore[arg-type]
        if best is None or len(convos) > len(best[1]):
            best = (agent["id"], convos)
    if best is None:
        raise SystemExit("no agent on this server can chat (runnable, with a model connection)")
    agent_id, convos = best
    longest = max(convos, key=lambda c: c.get("turns", 0))["conversation_id"] if convos else None
    return agent_id, [c["conversation_id"] for c in convos], longest


def phone(browser, width: int = 390, height: int = 844):
    ctx = browser.new_context(
        viewport={"width": width, "height": height},
        device_scale_factor=2,
        is_mobile=True,
        has_touch=True,
    )
    return ctx, ctx.new_page()


def drawer_open(page: Page) -> bool:
    return page.evaluate("document.querySelector('#ag-drawer')?.dataset.open === 'true'")


def open_drawer(page: Page) -> None:
    page.get_by_role("button", name="Open navigation").click()
    page.wait_for_timeout(320)


def swipe_left(page: Page) -> None:
    page.evaluate(
        """() => {
          const el = document.querySelector('#ag-drawer');
          const fire = (type, x) => el.dispatchEvent(new PointerEvent(type, {pointerId: 7, pointerType: 'touch', clientX: x, clientY: 400, bubbles: true}));
          fire('pointerdown', 260); fire('pointermove', 230); fire('pointermove', 170); fire('pointermove', 120); fire('pointerup', 120);
        }"""
    )
    page.wait_for_timeout(320)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:4190")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument(
        "--send", default="", help="Send this message to the chat agent's real model"
    )
    args = parser.parse_args()
    base = args.base.rstrip("/")
    args.out.mkdir(parents=True, exist_ok=True)
    agent, convos, longest = chat_agent(base)
    chat = f"/projects/{agent}/chat"

    with sync_playwright() as p:
        browser = p.chromium.launch()

        # ── drawer behaviour ──
        ctx, page = phone(browser)
        page.goto(base + "/projects")
        page.wait_for_load_state("networkidle")
        menu = page.get_by_role("button", name="Open navigation")
        check("phone top bar has the menu button", menu.is_visible())
        check("no bottom navigation bar", page.locator(".ag-bottom-nav").count() == 0)
        box = menu.bounding_box()
        check("menu button is 44x44", box and box["width"] >= 44 and box["height"] >= 44, box)
        bar = page.locator(".ag-mobile-topbar").bounding_box()
        check("top bar is 56 px high", bar and 55 <= bar["height"] <= 57, bar)
        open_drawer(page)
        check("drawer opens", drawer_open(page))
        check("menu button says it is expanded", menu.get_attribute("aria-expanded") == "true")
        focused = page.evaluate("document.activeElement?.getAttribute('aria-label')")
        check("focus moves to the close button", focused == "Close navigation", focused)
        locked = page.evaluate("getComputedStyle(document.querySelector('.ag-content')).overflowY")
        check("page behind does not scroll", locked == "hidden", locked)
        for _ in range(40):
            page.keyboard.press("Tab")
        inside = page.evaluate(
            "document.querySelector('#ag-drawer').contains(document.activeElement)"
        )
        check("Tab stays inside the drawer", inside)
        page.screenshot(path=str(args.out / "390-drawer.png"))
        page.keyboard.press("Escape")
        page.wait_for_timeout(320)
        check("Escape closes it", not drawer_open(page))
        focused = page.evaluate("document.activeElement?.getAttribute('aria-label')")
        check("focus returns to the menu button", focused == "Open navigation", focused)

        open_drawer(page)
        page.mouse.click(380, 400)  # the dimmed page, right of the drawer
        page.wait_for_timeout(320)
        check("tapping the page closes it", not drawer_open(page))
        open_drawer(page)
        swipe_left(page)
        check("swiping left closes it", not drawer_open(page))

        # every destination, from the drawer
        expected = {
            "New agent": "/create",
            "My agents": "/projects",
            "Templates": "/marketplace",
            "Run": "/run",
            "History": "/history",
            "Pipeline": "/pipeline",
            "Test Lab": "/test",
            "Export": "/export",
            "Runtime": "/runtime",
            "Settings": "/settings",
        }
        for label, path in expected.items():
            page.goto(base + "/projects")
            page.wait_for_load_state("networkidle")
            open_drawer(page)
            link = page.locator("#ag-drawer").get_by_role("link", name=label, exact=True)
            if not link.is_visible():
                # Simple mode: the advanced tools are one tap away, under "Advanced tools".
                page.locator("#ag-drawer .ag-drawer-toggle").click()
                page.wait_for_timeout(150)
            link.click()
            page.wait_for_timeout(400)
            url = page.url.removeprefix(base)
            check(f"drawer reaches {label}", url.startswith(path) and not drawer_open(page), url)
        open_drawer(page)
        page.locator("#ag-drawer").get_by_role("button", name="Search").click()
        page.wait_for_timeout(300)
        check("drawer opens search", page.locator(".ag-palette").count() == 1)
        page.keyboard.press("Escape")
        ctx.close()

        # small screen: everything in the drawer can be reached
        ctx, page = phone(browser, 320, 568)
        page.goto(base + "/projects")
        page.wait_for_load_state("networkidle")
        open_drawer(page)
        width = page.evaluate("document.querySelector('#ag-drawer').getBoundingClientRect().width")
        check("drawer is min(85vw, 320px) wide", abs(width - 272) < 2, width)
        account = page.locator("#ag-drawer .ag-drawer-profile")
        account.scroll_into_view_if_needed()
        check("account is reachable at 320x568", account.is_visible())
        page.screenshot(path=str(args.out / "320-drawer-bottom.png"))
        ctx.close()

        # ── agent menu, conversations, drafts ──
        ctx, page = phone(browser)
        page.goto(base + chat)
        page.wait_for_load_state("networkidle")
        title = page.locator(".ag-mobile-title .ag-mobile-titlebtn")
        check(
            "chat title is the agent's name with a menu",
            title.count() == 1 and title.get_attribute("aria-expanded") == "false",
        )
        check(
            "New conversation action in the top bar",
            page.get_by_role("button", name="New conversation").is_visible(),
        )
        title.click()
        page.wait_for_timeout(300)
        menu_panel = page.locator("#ag-agent-menu")
        labels = menu_panel.locator("a").all_inner_texts()
        check(
            "agent menu lists Overview, Chat, Knowledge, Tools",
            all(
                any(t.strip() == x for t in labels)
                for x in ["Overview", "Chat", "Knowledge", "Tools"]
            ),
            labels[:12],
        )
        check(
            "agent menu lists Run, Pipeline, Test Lab, Download code, Runtime",
            all(
                any(t.strip() in (x if isinstance(x, tuple) else (x,)) for t in labels)
                for x in ["Run", "Pipeline", "Test Lab", ("Download code", "Export"), "Runtime"]
            ),
        )
        page.wait_for_timeout(800)
        check(
            "agent menu lists conversations",
            menu_panel.locator(".ag-agent-menu-chat").count() == len(convos[:15]),
            menu_panel.locator(".ag-agent-menu-chat").count(),
        )
        page.screenshot(path=str(args.out / "390-agent-menu.png"))
        page.keyboard.press("Escape")

        box = page.get_by_label("Message")
        box.fill("unsent draft for the new thread")
        page.get_by_role("button", name="Open navigation").click()
        page.wait_for_timeout(300)
        page.locator("#ag-drawer").get_by_role("link", name="History", exact=True).click()
        page.wait_for_timeout(400)
        page.go_back()
        page.wait_for_load_state("networkidle")
        check(
            "draft survives leaving the chat",
            page.get_by_label("Message").input_value() == "unsent draft for the new thread",
        )
        page.reload()
        page.wait_for_load_state("networkidle")
        check(
            "draft survives a reload",
            page.get_by_label("Message").input_value() == "unsent draft for the new thread",
        )
        if longest:
            page.goto(f"{base}{chat}?c={longest}")
            page.wait_for_load_state("networkidle")
            page.wait_for_timeout(600)
            check("?c= opens that conversation", page.locator(".ag-bubble-user").count() > 0)
            check(
                "another conversation has its own (empty) draft",
                page.get_by_label("Message").input_value() == "",
            )
            page.get_by_label("Message").fill("draft in the old thread")
            page.get_by_role("button", name="New conversation").click()
            page.wait_for_timeout(500)
            check(
                "New conversation starts an empty thread",
                page.locator(".ag-bubble-user").count() == 0,
            )
            check(
                "the new thread keeps its own draft",
                page.get_by_label("Message").input_value() == "unsent draft for the new thread",
            )
            page.go_back()
            page.wait_for_timeout(800)
            check(
                "Back returns to the previous conversation",
                page.locator(".ag-bubble-user").count() > 0 and "c=" in page.url,
                page.url,
            )
            check(
                "and its draft",
                page.get_by_label("Message").input_value() == "draft in the old thread",
            )
            page.get_by_label("Message").fill("")
            # jump to latest
            page.evaluate("document.querySelector('.ag-content').scrollTop = 0")
            page.wait_for_timeout(400)
            jump = page.get_by_role("button", name="Scroll to the latest message")
            tall = page.evaluate(
                "(() => { const c = document.querySelector('.ag-content'); return c.scrollHeight > c.clientHeight + 400; })()"
            )
            if tall:
                check("jump-to-latest appears after scrolling up", jump.is_visible())
                page.screenshot(path=str(args.out / "390-chat-scrolled-up.png"))
                jump.click()
                page.wait_for_timeout(900)
                gap = page.evaluate(
                    "(() => { const c = document.querySelector('.ag-content'); return c.scrollHeight - c.scrollTop - c.clientHeight; })()"
                )
                check("and returns to the bottom", gap < 100, gap)
            else:
                print("skipped jump-to-latest: the conversation is too short to scroll")
            comp = page.locator(".ag-chat-composer").bounding_box()
            check(
                "message box sits at the bottom of the screen",
                comp and comp["y"] + comp["height"] >= 844 - 2,
                comp,
            )
        page.goto(base + chat)
        page.get_by_label("Message").fill("")
        hint = page.locator("#ag-composer-hint").count()
        check("no keyboard hints on a phone", hint == 0)

        if args.send:
            page.goto(base + chat)
            page.wait_for_load_state("networkidle")
            page.get_by_label("Message").fill(args.send)
            page.get_by_role("button", name="Send").click()
            stop = page.get_by_role("button", name="Stop")
            try:
                stop.wait_for(timeout=10000)
                check("Stop is offered while the reply streams", True)
            except Exception:
                check(
                    "Stop is offered while the reply streams",
                    False,
                    "reply finished before Stop was seen",
                )
            page.locator(".ag-turn-meta").last.wait_for(timeout=180000)
            answer = page.locator(".ag-answer").last.inner_text()
            check("the real model replied", len(answer.strip()) > 0, answer[:80])
            check("the address now names the conversation", "c=" in page.url, page.url)
            page.screenshot(path=str(args.out / "390-chat-live-reply.png"))
        ctx.close()

        # ── no sideways scrolling at phone widths ──
        for width in (320, 360, 375, 390, 412, 430):
            ctx, page = phone(browser, width, 568 if width == 320 else 844)
            for path in ("/projects", "/create", chat, f"/projects/{agent}", "/settings"):
                page.goto(base + path)
                page.wait_for_load_state("networkidle")
                over = page.evaluate(
                    "(() => { const c = document.querySelector('.ag-content'); return Math.max(document.documentElement.scrollWidth - innerWidth, c ? c.scrollWidth - c.clientWidth : 0); })()"
                )
                if over > 0:
                    check(f"{width}px {path}: no sideways scrolling", False, over)
            check(
                f"{width}px: no sideways scrolling on the main screens",
                not any(r for r in results if r[0].startswith(f"{width}px /") and not r[1]),
            )
            ctx.close()

        # ── desktop keeps the sidebar, has no drawer ──
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        page.goto(base + chat)
        page.wait_for_load_state("networkidle")
        check("desktop: sidebar shown", page.locator(".ag-sidebar").is_visible())
        check(
            "desktop: no menu button or drawer",
            not page.get_by_role("button", name="Open navigation").is_visible()
            and not page.locator("#ag-drawer").is_visible(),
        )
        check(
            "desktop: tabs shown under the agent name",
            page.locator(".ag-workspace-tabs").is_visible(),
        )
        check(
            "desktop: keyboard hint under the message box",
            page.locator("#ag-composer-hint").is_visible(),
        )
        ctx.close()
        browser.close()

    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
