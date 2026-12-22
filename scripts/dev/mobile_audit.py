"""Mobile audit of the Studio: every screen at phone, landscape and tablet sizes.

    .venv/Scripts/python.exe scripts/dev/mobile_audit.py --base http://127.0.0.1:4190 --out <dir> [--only 390]

For each screen it measures, in a real (Chromium) browser with touch emulation:
  * sideways scrolling of the page or the main content area, and the elements causing it;
  * tap targets under 24x24 px without the WCAG 2.5.8 spacing exception, and under 44 px;
  * text under 12 px; form fields under 16 px (iOS Safari zooms the page when they get focus);
  * controls hidden behind the fixed top or bottom bar, even when scrolled to the end.
Screenshots of the top and the end of each screen go to <out>/shots.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from _studio_targets import discover, resolve  # scripts/dev/_studio_targets.py
from playwright.sync_api import sync_playwright

ROUTES = [
    ("home", "/"),
    ("create", "/create"),
    ("projects", "/projects"),
    ("overview", "/projects/{agent}"),
    ("chat", "/projects/{agent}/chat"),
    ("knowledge", "/projects/{agent}/knowledge"),
    ("tools", "/projects/{agent}/tools"),
    ("workflow", "/projects/{agent}/workflow"),
    ("files", "/projects/{agent}/files"),
    ("versions", "/projects/{agent}/versions"),
    ("activity", "/projects/{agent}/activity"),
    ("agent-settings", "/projects/{agent}/settings"),
    ("pipeline", "/pipeline/{agent}"),
    ("pipeline-picker", "/pipeline"),
    ("run", "/run/{agent}"),
    ("run-result", "/run/{agent}?run={run}"),
    ("test-lab", "/test/{tests_agent}"),
    ("history", "/history"),
    ("history-run", "/history/{run}"),
    ("history-failed", "/history/{failed_run}"),
    ("marketplace", "/marketplace"),
    ("export", "/export/{agent}"),
    ("runtime", "/runtime/{agent}"),
    ("settings-models", "/settings/models"),
    ("settings-general", "/settings/general"),
    ("settings-defaults", "/settings/defaults"),
    ("settings-templates", "/settings/templates"),
    ("settings-shortcuts", "/settings/shortcuts"),
    ("settings-data", "/settings/data"),
    ("settings-account", "/settings/account"),
    ("settings-about", "/settings/about"),
    ("settings-audit", "/settings/audit"),
    ("not-found", "/no-such-page"),
]

PHONE = dict(is_mobile=True, has_touch=True, device_scale_factor=2)
VIEWPORTS = {
    "320": dict(viewport={"width": 320, "height": 568}, **PHONE),  # smallest phones (iPhone SE 1st gen)
    "360": dict(viewport={"width": 360, "height": 780}, **PHONE),  # common Android
    "375": dict(viewport={"width": 375, "height": 667}, **PHONE),  # iPhone SE 2nd/3rd gen
    "390": dict(viewport={"width": 390, "height": 844}, **PHONE),  # iPhone 13/14/15
    "412": dict(viewport={"width": 412, "height": 915}, **PHONE),  # Pixel 7
    "430": dict(viewport={"width": 430, "height": 932}, **PHONE),  # iPhone Pro Max
    "844x390": dict(viewport={"width": 844, "height": 390}, **PHONE),  # phone held sideways
    "768": dict(viewport={"width": 768, "height": 1024}, is_mobile=True, has_touch=True, device_scale_factor=2),  # tablet
}

MEASURE = r"""
(phase) => {
  const vw = window.innerWidth, vh = window.innerHeight;
  const visible = (el) => {
    if (el.checkVisibility && !el.checkVisibility({ contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })) return false;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const describe = (el) => {
    let d = el.tagName.toLowerCase();
    if (el.id) d += '#' + el.id;
    const cls = (typeof el.className === 'string' ? el.className : '').trim().split(/\s+/).filter(Boolean).slice(0, 3);
    if (cls.length) d += '.' + cls.join('.');
    const label = (el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return label ? `${d} "${label}"` : d;
  };
  const clipAncestor = (el) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.overflowX !== 'visible') return p;
    }
    return null;
  };
  const main = document.querySelector('.ag-content') || document.querySelector('.ag-main');
  const out = { vw, vh, phase };
  out.docOverflow = document.documentElement.scrollWidth - vw;
  out.mainOverflow = main ? main.scrollWidth - main.clientWidth : null;

  // Elements reaching past the screen edge that are not inside a smaller clipping/scrolling box.
  const all = [...document.querySelectorAll('body *')];
  const offenders = [];
  for (const el of all) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right <= vw + 1 && r.left >= -1) continue;
    const s = getComputedStyle(el);
    if (s.position === 'fixed' && (r.left >= vw || r.right <= 0)) continue; // parked off screen
    const clip = clipAncestor(el);
    if (clip && clip !== main && clip !== document.body && clip !== document.documentElement) {
      const cr = clip.getBoundingClientRect();
      if (cr.right <= vw + 1 && cr.left >= -1) continue; // contained by a box that fits
    }
    offenders.push(el);
  }
  out.overflow = offenders.filter((el) => !offenders.includes(el.parentElement)).slice(0, 8).map((el) => {
    const r = el.getBoundingClientRect();
    return `${describe(el)} [${Math.round(r.left)}..${Math.round(r.right)}]`;
  });

  // Horizontal scrollers (intentional or not).
  out.scrollers = all.filter((el) => {
    if (!visible(el)) return false;
    const s = getComputedStyle(el);
    return (s.overflowX === 'auto' || s.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1;
  }).slice(0, 8).map((el) => `${describe(el)} (${el.scrollWidth}/${el.clientWidth})`);

  // Tap targets.
  const sel = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=switch], [role=checkbox], [role=radio], [role=menuitem], [role=option], [role=link]';
  const targets = [...document.querySelectorAll(sel)].filter((el) => {
    if (!visible(el)) return false;
    if (el.closest('[aria-hidden="true"]')) return false;
    const r = el.getBoundingClientRect();
    if (r.right < 0 || r.left > vw) return false;
    // Links inside running text are exempt from target size rules.
    if (el.tagName === 'A' && getComputedStyle(el).display === 'inline') {
      const p = el.parentElement;
      if (p && p.innerText.trim().length > el.innerText.trim().length + 20) return false;
    }
    return true;
  });
  // Drop targets nested inside another target (the outer one is what gets tapped).
  const outer = targets.filter((el) => !targets.some((o) => o !== el && o.contains(el)));
  const rects = outer.map((el) => el.getBoundingClientRect());
  const under24 = [], under44 = [];
  outer.forEach((el, i) => {
    const r = rects[i];
    const w = r.width, h = r.height;
    if (Math.min(w, h) < 44) under44.push(el);
    if (Math.min(w, h) >= 24) return;
    const cx = r.left + w / 2, cy = r.top + h / 2;
    // WCAG 2.5.8 spacing exception: a 24 px circle on the centre touches no other target.
    let spaced = true;
    rects.forEach((o, j) => {
      if (j === i || !spaced) return;
      const dx = Math.max(o.left - cx, 0, cx - o.right), dy = Math.max(o.top - cy, 0, cy - o.bottom);
      if (Math.hypot(dx, dy) < 12) spaced = false;
    });
    if (!spaced) under24.push(`${describe(el)} ${Math.round(w)}x${Math.round(h)}`);
  });
  out.targets = outer.length;
  out.under24 = under24.slice(0, 12);
  out.under24Count = under24.length;
  out.under44Count = under44.length;
  out.under44 = under44.slice(0, 40).map((el) => { const r = el.getBoundingClientRect(); return `${describe(el)} ${Math.round(r.width)}x${Math.round(r.height)}`; });

  // Small text.
  const small = new Map();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.textContent.trim()) continue;
    const p = n.parentElement;
    if (!p || !visible(p) || p.closest('.ag-sr-only, [aria-hidden="true"]')) continue;
    const fs = parseFloat(getComputedStyle(p).fontSize);
    if (fs < 12) {
      const k = `${fs}px`;
      if (!small.has(k)) small.set(k, []);
      const list = small.get(k);
      if (list.length < 4) list.push(n.textContent.trim().slice(0, 30));
      else list.count = (list.count || 4) + 1;
    }
  }
  out.smallText = Object.fromEntries([...small.entries()].map(([k, v]) => [k, { examples: v, count: v.count || v.length }]));

  // Form fields that make iOS Safari zoom on focus.
  out.zoomFields = [...document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]), select, textarea')]
    .filter(visible)
    .filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16)
    .map((el) => `${describe(el)} ${getComputedStyle(el).fontSize}`).slice(0, 6);

  // Controls covered by fixed or sticky bars (checked at the current scroll position).
  const covered = [];
  outer.forEach((el, i) => {
    const r = rects[i];
    if (r.bottom <= 0 || r.top >= vh) return;
    const x = Math.min(Math.max(r.left + r.width / 2, 1), vw - 1), y = Math.min(Math.max(r.top + r.height / 2, 1), vh - 1);
    const hit = document.elementFromPoint(x, y);
    if (!hit || el.contains(hit) || hit.contains(el)) return;
    const bar = hit.closest('.ag-mobile-topbar, .ag-topbar, .ag-chat-composer, .pl-toolbar, .ag-toasts, [role=dialog]');
    const isTop = bar && bar.matches('.ag-mobile-topbar, .ag-topbar, .pl-toolbar');
    if (bar && !bar.contains(el) && (phase === 'top' ? isTop : !isTop)) covered.push(`${describe(el)} under ${describe(bar).slice(0, 40)}`);
  });
  out.covered = covered.slice(0, 8);
  // Controls below the bottom edge even at the end of the scroll.
  out.belowFold = phase === 'end' ? outer.filter((el, i) => rects[i].top >= vh - 2).map(describe).slice(0, 6) : [];
  return out;
}
"""

SCROLL_END = r"""
() => {
  const scrollers = [document.scrollingElement, ...document.querySelectorAll('*')].filter((e) => {
    if (e === document.scrollingElement) return true;
    const s = getComputedStyle(e);
    return /(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 1;
  });
  for (const s of scrollers) s.scrollTop = s.scrollHeight;
  return scrollers.length;
}
"""


def settle(page) -> None:
    try:
        page.wait_for_load_state("networkidle", timeout=8000)
    except Exception:
        pass
    page.wait_for_timeout(700)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:4190")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--only", nargs="*", default=None)
    ap.add_argument("--routes", nargs="*", default=None)
    ap.add_argument("--theme", default="light")
    args = ap.parse_args()
    routes = resolve(ROUTES, discover(args.base))
    shots = args.out / "shots"
    shots.mkdir(parents=True, exist_ok=True)
    results: dict[str, dict[str, object]] = {}
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for vp_name, opts in VIEWPORTS.items():
            if args.only and vp_name not in args.only:
                continue
            ctx = browser.new_context(**opts, color_scheme=args.theme)
            page = ctx.new_page()
            errors: list[str] = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            for name, route in routes:
                if args.routes and name not in args.routes:
                    continue
                errors.clear()
                page.goto(args.base + route)
                settle(page)
                top = page.evaluate(MEASURE, "top")
                page.screenshot(path=str(shots / f"{vp_name}-{name}-top.png"))
                page.evaluate(SCROLL_END)
                page.wait_for_timeout(300)
                end = page.evaluate(MEASURE, "end")
                page.screenshot(path=str(shots / f"{vp_name}-{name}-end.png"))
                results[f"{vp_name} {name}"] = {"top": top, "end": end, "errors": list(errors)}
                flag = []
                if max(top["docOverflow"], top["mainOverflow"] or 0) > 1:
                    flag.append(f"SIDEWAYS doc+{top['docOverflow']} main+{top['mainOverflow']}")
                if top["under24Count"]:
                    flag.append(f"<24px x{top['under24Count']}")
                if top["covered"] or end["covered"]:
                    flag.append(f"covered x{len(top['covered']) + len(end['covered'])}")
                if end["belowFold"]:
                    flag.append(f"unreachable x{len(end['belowFold'])}")
                if errors:
                    flag.append(f"JS errors x{len(errors)}")
                print(f"{vp_name:>8} {name:<20} targets={top['targets']:<3} <44={top['under44Count']:<3} {' '.join(flag)}", flush=True)
            ctx.close()
        browser.close()
    (args.out / "results.json").write_text(json.dumps(results, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
