"""Desktop regression check for the screens the mobile fixes touched (1440x900, mouse).

    .venv/Scripts/python.exe scripts/dev/desktop_check.py --out <dir>
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from _studio_targets import discover, resolve  # scripts/dev/_studio_targets.py
from playwright.sync_api import sync_playwright

ROUTES = [
    ("create", "/create"),
    ("overview", "/projects/{agent}"),
    ("history", "/history"),
    ("run-result", "/run/{agent}?run={run}"),
    ("history-run", "/history/{run}"),
    ("knowledge", "/projects/{agent}/knowledge"),
]
PROBE = """() => {
  const q = (s) => document.querySelector(s);
  const out = { sideways: document.querySelector('.ag-content').scrollWidth - document.querySelector('.ag-content').clientWidth };
  const btn = q('.ag-btn'); if (btn) out.button = Math.round(btn.getBoundingClientRect().height);
  const input = q('.ag-input, .ag-textarea'); if (input) out.fieldFont = getComputedStyle(input).fontSize;
  const main = q('.ag-overview-main'); if (main) out.overviewMain = Math.round(main.getBoundingClientRect().width) + ' of ' + Math.round(main.parentElement.getBoundingClientRect().width);
  const agentCol = q('.op-col-agent'); if (agentCol) out.agentColumn = getComputedStyle(agentCol).display;
  return out;
}"""


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:4190")
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    routes = resolve(ROUTES, discover(args.base))
    args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        for name, route in routes:
            page.goto(args.base + route)
            try:
                page.wait_for_load_state("networkidle", timeout=8000)
            except Exception:
                pass
            page.wait_for_timeout(500)
            print(f"{name:<12} {page.evaluate(PROBE)}", flush=True)
            page.screenshot(path=str(args.out / f"1440-{name}.png"))
        browser.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
