"""Capture Studio screenshots from a running server, for visual review.

    .venv/Scripts/python.exe scripts/dev/studio_screens.py [--base http://127.0.0.1:4180]
        [--out <dir>] [--routes /projects /history ...] [--themes light dark]
        [--sizes desktop phone] [--project <agent id>]

Start the server first (``e2e/web/serve.py`` runs the real backend in local mode with a
scripted model TEST DOUBLE). Screens show whatever that server holds — nothing is staged
by this script except an optional agent created through the real API (``--seed``), so the
project-scoped pages have something to show.

Writes ``<out>/<size>-<theme>-<route>.png`` and prints the list.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.request
from pathlib import Path

SIZES = {
    "desktop": {"viewport": {"width": 1440, "height": 900}},
    "laptop": {"viewport": {"width": 1280, "height": 800}},
    "tablet": {"viewport": {"width": 1024, "height": 768}},
    "phone": {"viewport": {"width": 390, "height": 844}, "is_mobile": True, "has_touch": True, "device_scale_factor": 2},
}

DEFAULT_ROUTES = [
    "/projects",
    "/create",
    "/projects/{id}",
    "/pipeline/{id}",
    "/run/{id}",
    "/test/{id}",
    "/history",
    "/marketplace",
    "/export/{id}",
    "/runtime/{id}",
    "/settings/general",
    "/settings/models",
]


def api(base: str, path: str, body: dict | None = None) -> dict | list:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        f"{base}{path}", data=data, headers={"Content-Type": "application/json"}, method="POST" if data else "GET"
    )
    with urllib.request.urlopen(req, timeout=30) as resp:  # noqa: S310 - local URL
        return json.loads(resp.read() or b"null")


def seed(base: str) -> str:
    """Create one agent from a starter template through the real API (local mode)."""
    templates = api(base, "/api/v1/templates")
    assert isinstance(templates, list) and templates, "the server lists no templates"
    agent = api(base, "/api/v1/agents", {"template_id": templates[0]["id"], "name": "Screenshot sample"})
    assert isinstance(agent, dict)
    return str(agent["id"])


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base", default="http://127.0.0.1:4180")
    parser.add_argument("--out", default="studio-screens")
    parser.add_argument("--routes", nargs="*", default=DEFAULT_ROUTES)
    parser.add_argument("--themes", nargs="*", default=["light", "dark"])
    parser.add_argument("--sizes", nargs="*", default=["desktop", "phone"])
    parser.add_argument("--project", default=None, help="Agent id for {id} routes (default: first listed)")
    parser.add_argument("--seed", action="store_true", help="Create an agent from a template if none exists")
    parser.add_argument("--developer", action="store_true", help="Capture in Developer mode")
    args = parser.parse_args()

    from playwright.sync_api import sync_playwright

    project = args.project
    if project is None:
        listed = api(args.base, "/api/v1/agents")
        if isinstance(listed, list) and listed:
            project = str(listed[0]["id"])
        elif args.seed:
            project = seed(args.base)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    written: list[str] = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for size in args.sizes:
            for theme in args.themes:
                context = browser.new_context(**SIZES[size], color_scheme="dark" if theme == "dark" else "light")
                context.add_init_script(
                    f"localStorage.setItem('ag.theme', '{theme}');"
                    f"localStorage.setItem('ag.developer_mode', '{'1' if args.developer else '0'}');"
                )
                page = context.new_page()
                for route in args.routes:
                    if "{id}" in route and not project:
                        continue
                    path = route.replace("{id}", project or "")
                    page.goto(f"{args.base}{path}", wait_until="networkidle")
                    page.wait_for_timeout(400)
                    name = re.sub(r"[^a-z0-9]+", "-", route.replace("{id}", "id").lower()).strip("-") or "home"
                    file = out / f"{size}-{theme}-{name}.png"
                    page.screenshot(path=str(file), full_page=False)
                    written.append(str(file))
                context.close()
        browser.close()
    print("\n".join(written))
    return 0


if __name__ == "__main__":
    sys.exit(main())
