"""Cold load of Studio screens on a throttled phone profile (Lighthouse's mobile defaults:
150 ms round trip, 1.6 Mbit/s down, 750 kbit/s up, CPU slowed 4x), in Chromium.

    .venv/Scripts/python.exe scripts/dev/mobile_perf.py --base http://127.0.0.1:4190 [--runs 3]
"""

from __future__ import annotations

import argparse
import statistics
import sys

from _studio_targets import discover, resolve  # scripts/dev/_studio_targets.py
from playwright.sync_api import sync_playwright

ROUTES = [
    ("projects", "/projects"),
    ("chat", "/projects/{agent}/chat"),
    ("pipeline", "/pipeline/{agent}"),
]

PAINT = r"""
() => new Promise((resolve) => {
  const out = {};
  const fcp = performance.getEntriesByName('first-contentful-paint')[0];
  out.fcp = fcp ? fcp.startTime : null;
  let lcp = null;
  new PerformanceObserver((list) => { for (const e of list.getEntries()) lcp = e.startTime; })
    .observe({ type: 'largest-contentful-paint', buffered: true });
  setTimeout(() => { out.lcp = lcp; out.dcl = performance.timing.domContentLoadedEventEnd - performance.timing.navigationStart; resolve(out); }, 500);
})
"""


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:4190")
    ap.add_argument("--runs", type=int, default=3)
    args = ap.parse_args()
    routes = resolve(ROUTES, discover(args.base))
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for name, route in routes:
            samples = []
            for _ in range(args.runs):
                ctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=3)
                page = ctx.new_page()
                cdp = ctx.new_cdp_session(page)
                cdp.send("Network.enable")
                cdp.send("Network.setCacheDisabled", {"cacheDisabled": True})
                cdp.send("Network.emulateNetworkConditions", {"offline": False, "latency": 150, "downloadThroughput": 1.6 * 1024 * 1024 / 8, "uploadThroughput": 750 * 1024 / 8})
                cdp.send("Emulation.setCPUThrottlingRate", {"rate": 4})
                sizes: dict[str, float] = {}
                urls: dict[str, str] = {}
                cdp.on("Network.requestWillBeSent", lambda e: urls.__setitem__(e["requestId"], e["request"]["url"]))
                cdp.on("Network.loadingFinished", lambda e: sizes.__setitem__(e["requestId"], e["encodedDataLength"]))
                page.goto(args.base + route, wait_until="load", timeout=120000)
                # "Usable": the page heading or the chat composer is on screen.
                page.wait_for_selector("h1, .ag-chat-composer textarea, .pl-toolbar", timeout=120000)
                try:
                    page.wait_for_load_state("networkidle", timeout=30000)
                except Exception:
                    pass
                m = page.evaluate(PAINT)
                total = sum(sizes.values())
                by_host: dict[str, float] = {}
                for rid, size in sizes.items():
                    u = urls.get(rid, "")
                    host = "this server" if u.startswith(args.base) else u.split("/")[2] if "//" in u else "other"
                    by_host[host] = by_host.get(host, 0) + size
                samples.append((m, total, len(sizes), by_host))
                ctx.close()
            fcp = statistics.median(s[0]["fcp"] or 0 for s in samples)
            lcp = statistics.median(s[0]["lcp"] or 0 for s in samples)
            kb = statistics.median(s[1] for s in samples) / 1024
            hosts = {h: round(v / 1024) for h, v in samples[-1][3].items()}
            print(f"{name:<10} FCP {fcp / 1000:.2f}s  LCP {lcp / 1000:.2f}s  transferred {kb:.0f} KB in {samples[-1][2]} requests  {hosts}", flush=True)
        browser.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
