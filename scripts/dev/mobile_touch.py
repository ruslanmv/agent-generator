"""Touch interactions on a phone-sized screen (Chromium with touch emulation).

    .venv/Scripts/python.exe scripts/dev/mobile_touch.py --base http://127.0.0.1:4190 --out <dir>

Checks: the navigation drawer (opened by a tap on the menu button) and the search palette fit
the screen at 320 px, and the drawer closes with a tap on the page; on the pipeline
canvas a one-finger drag pans, a two-finger pinch zooms and a tap on a node opens its
editor as a sheet that fits the screen. Nothing is saved or sent.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

from _studio_targets import discover  # scripts/dev/_studio_targets.py
from playwright.sync_api import sync_playwright

FITS = """(sel) => { const el = document.querySelector(sel); if (!el) return 'missing';
  const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), vw: innerWidth, vh: innerHeight,
  fits: r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1 }; }"""
TRANSFORM = "() => document.querySelector('.pl-world')?.style.transform || null"


def touch(cdp, kind: str, points: list[tuple[float, float]]) -> None:
    cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [{"x": x, "y": y, "id": i} for i, (x, y) in enumerate(points)]})


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:4190")
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    A = discover(args.base).agent
    if not A:
        print("The server has no agent to open; create one first (run_platform.py starts an empty one).")
        return 2
    args.out.mkdir(parents=True, exist_ok=True)
    ok = True

    def check(label: str, cond: bool, detail: object = "") -> None:
        nonlocal ok
        ok = ok and cond
        print(f"{'PASS' if cond else 'FAIL'}  {label}  {detail}", flush=True)

    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(viewport={"width": 320, "height": 568}, is_mobile=True, has_touch=True, device_scale_factor=2)
        page = ctx.new_page()
        page.goto(args.base + "/projects")
        page.wait_for_load_state("networkidle")

        # Navigation drawer (replaced the bottom bar and its More sheet)
        page.get_by_role("button", name="Open navigation").tap()
        page.wait_for_timeout(400)
        drawer = page.evaluate(FITS, "#ag-drawer")
        page.screenshot(path=str(args.out / "320-drawer.png"))
        check("Drawer fits a 320x568 screen", isinstance(drawer, dict) and drawer["fits"], drawer)
        page.touchscreen.tap(310, 300)  # the dimmed page beside the drawer
        page.wait_for_timeout(400)
        check("Drawer closes with a tap on the page", page.evaluate("document.querySelector('#ag-drawer').dataset.open") == "false")

        # Search palette (from the drawer)
        page.get_by_role("button", name="Open navigation").tap()
        page.wait_for_timeout(400)
        page.locator("#ag-drawer").get_by_role("button", name=re.compile("search", re.I)).tap()
        page.wait_for_timeout(400)
        page.keyboard.type("travel")
        page.wait_for_timeout(400)
        pal = page.evaluate(FITS, ".ag-palette")
        page.screenshot(path=str(args.out / "320-search.png"))
        check("Search palette fits a 320x568 screen", isinstance(pal, dict) and pal["fits"], pal)
        fs = page.evaluate("() => getComputedStyle(document.querySelector('.ag-palette input')).fontSize")
        check("Search field is at least 16px (no iOS zoom)", float(fs.rstrip("px")) >= 16, fs)
        page.keyboard.press("Escape")
        ctx.close()

        # Pipeline canvas at 390 x 844
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
        page = ctx.new_page()
        cdp = ctx.new_cdp_session(page)
        page.goto(args.base + f"/pipeline/{A}")
        page.wait_for_load_state("networkidle")
        page.locator(".ag-segmented button", has_text="Canvas").first.tap()
        page.wait_for_selector(".pl-node-head")
        page.wait_for_timeout(500)
        box = page.locator(".pl-canvas").bounding_box()
        assert box
        # Find an empty spot on the canvas background for the gestures.
        empty = page.evaluate(
            """([x0, y0, w, h]) => {
              for (let fy = 0.3; fy < 0.95; fy += 0.05) for (let fx = 0.3; fx < 0.9; fx += 0.05) {
                const x = x0 + w * fx, y = y0 + h * fy;
                // Clear for 40 px around: touches near a node snap onto it, as on real phones.
                const clear = [[0, 0], [40, 0], [-40, 0], [0, 40], [0, -40], [28, 28], [-28, 28], [28, -28], [-28, -28]].every(([dx, dy]) => {
                  const e = document.elementFromPoint(x + dx, y + dy);
                  return e && e.closest('.pl-canvas') && !e.closest('[data-node-key], [data-edge-key], [data-port], .pl-canvas-controls');
                });
                if (clear) return [x, y];
              }
              return null;
            }""",
            [box["x"], box["y"], box["width"], box["height"]],
        )
        assert empty, "no empty spot on the canvas"
        cx, cy = empty
        before = page.evaluate(TRANSFORM)
        touch(cdp, "touchStart", [(cx, cy)])
        for i in range(1, 11):
            touch(cdp, "touchMove", [(cx - 6 * i, cy - 3 * i)])
        touch(cdp, "touchEnd", [])
        page.wait_for_timeout(200)
        after_pan = page.evaluate(TRANSFORM)
        check("One-finger drag pans the canvas", before != after_pan, f"{before} -> {after_pan}")

        def scale(t: str | None) -> float:
            m = re.search(r"scale\(([\d.]+)\)", t or "")
            return float(m.group(1)) if m else 0.0

        touch(cdp, "touchStart", [(cx - 20, cy), (cx + 20, cy)])
        for i in range(1, 11):
            touch(cdp, "touchMove", [(cx - 20 - 8 * i, cy), (cx + 20 + 8 * i, cy)])
        touch(cdp, "touchEnd", [])
        page.wait_for_timeout(200)
        after_pinch = page.evaluate(TRANSFORM)
        check("Two-finger pinch zooms the canvas", scale(after_pinch) > scale(after_pan), f"{scale(after_pan)} -> {scale(after_pinch)}")
        page.screenshot(path=str(args.out / "390-canvas-after-gestures.png"))

        # Tap a node: its editor opens as a sheet.
        page.get_by_role("button", name=re.compile("fit|reset", re.I)).first.tap() if page.get_by_role("button", name=re.compile("fit", re.I)).count() else None
        page.wait_for_timeout(300)
        page.locator(".pl-node-head").first.tap()
        page.wait_for_timeout(500)
        sh = page.evaluate(FITS, ".pl-sheet")
        page.screenshot(path=str(args.out / "390-node-sheet.png"))
        check("Tapping a node opens its editor in a sheet that fits", isinstance(sh, dict) and sh["fits"], sh)
        scrollable = page.evaluate("() => { const s = document.querySelector('.pl-sheet'); if (!s) return null; const sc = [s, ...s.querySelectorAll('*')].find((e) => /(auto|scroll)/.test(getComputedStyle(e).overflowY)); return sc ? [sc.scrollHeight, sc.clientHeight] : 'none'; }")
        check("The sheet's content can scroll", scrollable not in (None, "none"), scrollable)
        ctx.close()

        # Phone held sideways: chat composer stays on screen.
        ctx = browser.new_context(viewport={"width": 844, "height": 390}, is_mobile=True, has_touch=True, device_scale_factor=2)
        page = ctx.new_page()
        page.goto(args.base + f"/projects/{A}/chat")
        page.wait_for_load_state("networkidle")
        page.wait_for_timeout(500)
        # Landscape uses the desktop layout: the message box is below the project header and is
        # reached by scrolling the content area.
        page.evaluate("() => { const c = document.querySelector('.ag-content'); c.scrollTop = c.scrollHeight; }")
        page.wait_for_timeout(300)
        comp = page.evaluate(FITS, "textarea")
        page.screenshot(path=str(args.out / "844x390-chat.png"))
        check("Chat message box can be scrolled onto the screen with the phone sideways", isinstance(comp, dict) and comp["fits"], comp)
        ctx.close()
        browser.close()
    print("ALL PASS" if ok else "SOME CHECKS FAILED")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
