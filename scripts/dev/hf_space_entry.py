"""Screenshots of what a visitor sees when entering the public Space (read-only visit).

    .venv/Scripts/python.exe scripts/dev/hf_space_entry.py <out-dir> [owner/space]

Opens the Space page on huggingface.co (the app in its frame) and the app's direct
address, at desktop and phone sizes, and prints which entry screen each shows.
Nothing is clicked or submitted.
"""
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

OUT = Path(sys.argv[1])
OUT.mkdir(parents=True, exist_ok=True)
REPO = sys.argv[2] if len(sys.argv) > 2 else "ruslanmv/agent-generator"
SPACE = f"https://huggingface.co/spaces/{REPO}"
DIRECT = f"https://{REPO.replace('/', '-').lower()}.hf.space/"
MARKERS = ["Continue with Hugging Face", "Welcome to Agent Generator", "Setup required"]

def frame_text(page):
    texts = []
    for f in page.frames:
        try:
            texts.append(f.evaluate("() => document.body ? document.body.innerText.slice(0, 400) : ''"))
        except Exception:
            pass
    return "\n".join(texts)

with sync_playwright() as p:
    b = p.chromium.launch()
    for label, opts in (("desktop", dict(viewport={"width": 1440, "height": 900})),
                        ("phone", dict(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=2))):
        for name, url in (("space-page", SPACE), ("direct", DIRECT)):
            c = b.new_context(**opts)
            pg = c.new_page()
            r = pg.goto(url, wait_until="domcontentloaded", timeout=60000)
            status = r.status if r else None
            found = None
            for _ in range(60):
                t = frame_text(pg)
                found = next((m for m in MARKERS if m in t), None)
                if found:
                    break
                pg.wait_for_timeout(1000)
            pg.wait_for_timeout(1500)
            pg.screenshot(path=str(OUT / f"{label}-{name}.png"))
            first = frame_text(pg).strip().splitlines()
            print(f"{label:<8} {name:<11} HTTP {status}  marker={found!r}  text: {' | '.join(line for line in first[:6] if line.strip())[:160]}")
            c.close()
    b.close()
