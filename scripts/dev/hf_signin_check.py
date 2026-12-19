"""Browser check of "Continue with Hugging Face" against the real platform.

TEST DOUBLE: FakeHuggingFace plays huggingface.co's authorize (auto-consent), token and
userinfo endpoints. TEST DOUBLE: the scripted model plays the Inference Providers router
for "Connect Hugging Face models" (it accepts only the token that consent issued).
Everything else is the real backend, with hf/serve.py's entry middleware, and the real
built web app (needs frontend/dist).

    .venv/Scripts/python.exe scripts/dev/hf_signin_check.py <out-dir>
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

from playwright.sync_api import sync_playwright

from agent_generator.testing.scripted_model import MODEL_ID, ScriptedModel

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(sys.argv[1])
OUT.mkdir(parents=True, exist_ok=True)
APP_PORT, HF_PORT, HOST_PORT = 4195, 4196, 4197
APP = f"http://127.0.0.1:{APP_PORT}"
OWNER_EMAIL = "owner@example.com"
OWNER_PASSWORD = secrets.token_urlsafe(18)
#: What the test-double Hugging Face issues for an inference-api consent; the scripted
#: router accepts only this, so a passing connection test proves the stored token is used.
ROUTER_TOKEN = "hf-inference-token-for-local-check"
results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (f" — {detail}" if detail else ""), flush=True)


class FakeHuggingFace:
    """TEST DOUBLE for huggingface.co OAuth: approves every request automatically."""

    def __init__(self) -> None:
        self.codes: dict[str, tuple[str, str]] = {}
        self.tokens: dict[str, dict] = {}
        self.authorize_queries: list[dict] = []
        self.last_person: dict | None = None
        self.people = iter(
            [
                {"sub": "65aa00000000000000000001", "preferred_username": "ada-builds",
                 "name": "Ada", "picture": "https://cdn-avatars.huggingface.co/ada.png"},
                {"sub": "65aa00000000000000000002", "preferred_username": "grace-codes",
                 "name": "Grace", "picture": "https://cdn-avatars.huggingface.co/grace.png"},
            ]
        )
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                return

            def _json(self, status, body):
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                url = urlsplit(self.path)
                if url.path == "/oauth/authorize":
                    q = {k: v[0] for k, v in parse_qs(url.query).items()}
                    fake.authorize_queries.append(q)
                    code = secrets.token_urlsafe(12)
                    models = "inference-api" in q.get("scope", "").split()
                    # "Connect Hugging Face models" is consented by whoever is signed in.
                    person = fake.last_person if models and fake.last_person else next(fake.people)
                    fake.last_person = person
                    fake.codes[code] = (q["code_challenge"], json.dumps(person), q.get("scope", ""))
                    self.send_response(302)
                    self.send_header(
                        "Location", q["redirect_uri"] + "?" + urlencode({"code": code, "state": q["state"]})
                    )
                    self.end_headers()
                    return
                if url.path == "/oauth/userinfo":
                    token = self.headers.get("Authorization", "").removeprefix("Bearer ")
                    if token in fake.tokens:
                        self._json(200, fake.tokens[token])
                        return
                self._json(401, {"error": "invalid_token"})

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                form = {k: v[0] for k, v in parse_qs(self.rfile.read(length).decode()).items()}
                issued = fake.codes.pop(form.get("code", ""), None)
                if self.path != "/oauth/token" or issued is None:
                    self._json(400, {"error": "invalid_grant"})
                    return
                challenge, profile, scope = issued
                digest = hashlib.sha256(form["code_verifier"].encode()).digest()
                if base64.urlsafe_b64encode(digest).rstrip(b"=").decode() != challenge:
                    self._json(400, {"error": "invalid_grant"})
                    return
                models = "inference-api" in scope.split()
                token = ROUTER_TOKEN if models else secrets.token_urlsafe(16)
                fake.tokens[token] = json.loads(profile)
                self._json(200, {"access_token": token, "token_type": "bearer", "scope": scope})

        self.server = ThreadingHTTPServer(("127.0.0.1", HF_PORT), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()


class HostPage(BaseHTTPRequestHandler):
    """Plays the Hugging Face Space page: another site that embeds the app."""

    def log_message(self, *args):
        return

    def do_GET(self):
        body = (
            "<!doctype html><meta charset='utf-8'><title>Space page</title><body style='margin:0;font-family:sans-serif'>"
            "<div style='padding:12px 20px;border-bottom:1px solid #ddd'>huggingface.co · Spaces · "
            "ruslanmv/agent-generator</div>"
            f"<iframe src='{APP}/' style='border:0;width:100%;height:calc(100vh - 46px)'></iframe>"
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(body)


LAUNCHER = f"""
import asyncio, sys
sys.path[:0] = [{str(ROOT / 'hf')!r}, {str(ROOT / 'backend')!r}]
import uvicorn, serve
from app.main import app
asyncio.run(serve.bootstrap({OWNER_EMAIL!r}, {OWNER_PASSWORD!r}))
app.middleware("http")(serve.hf_frame_entry)
uvicorn.run(app, host="127.0.0.1", port={APP_PORT}, log_level="warning")
"""


def start_platform(data: Path, router_url: str) -> subprocess.Popen:
    from cryptography.fernet import Fernet

    env = {k: v for k, v in os.environ.items() if not k.startswith("AG_")}
    env.update(
        {
            "AG_ENV": "dev",
            "AG_AUTH_MODE": "password",
            "AG_ALLOW_SIGNUP": "false",
            "AG_HF_OAUTH_CLIENT_ID": "fake-client-for-local-check",
            "AG_HF_OAUTH_PROVIDER_URL": f"http://127.0.0.1:{HF_PORT}",
            "AG_DATABASE_URL": f"sqlite+aiosqlite:///{(data / 'app.db').as_posix()}",
            "AG_DATA_DIR": str(data / "files"),
            "AG_SECRETS_KEY": Fernet.generate_key().decode(),
            "AG_JWT_SECRET": secrets.token_hex(32),
            "AG_SPA_DIR": str(ROOT / "frontend" / "dist"),
            "AG_PUBLIC_URL": APP,
            "AG_PRODUCT_ANALYTICS": "false",
            # "Connect Hugging Face models", against the scripted router (test double).
            "AG_HF_OAUTH_INFERENCE": "true",
            "AG_HF_INFERENCE_BASE_URL": router_url,
            "AG_HF_INFERENCE_MODELS": json.dumps([MODEL_ID]),
        }
    )
    launcher = data / "launch.py"
    launcher.write_text(LAUNCHER, encoding="utf-8")
    proc = subprocess.Popen([sys.executable, str(launcher)], cwd=ROOT / "backend", env=env)
    for _ in range(60):
        try:
            urllib.request.urlopen(APP + "/readyz", timeout=2)
            return proc
        except Exception:
            time.sleep(1)
    proc.kill()
    raise SystemExit("platform did not start")


def session_of(page) -> dict:
    return page.evaluate("fetch('/api/v1/auth/session').then(r => r.json())")


def main() -> int:
    fake = FakeHuggingFace()
    host = ThreadingHTTPServer(("127.0.0.1", HOST_PORT), HostPage)
    threading.Thread(target=host.serve_forever, daemon=True).start()
    data = Path(tempfile.mkdtemp(prefix="hf-flow-"))
    router = ScriptedModel(api_key=ROUTER_TOKEN).start()
    proc = start_platform(data, router.base_url)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()

            # ── direct visit (the Space's own URL) ──
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page.goto(APP + "/")
            hf_button = page.get_by_role("link", name="Continue with Hugging Face")
            hf_button.wait_for()
            text = page.locator("body").inner_text()
            check("sign-in offers Hugging Face", hf_button.is_visible())
            check("no guest builder anywhere", "guest" not in text.lower(), "")
            check("email form is one link away, not shown", page.locator("#email").count() == 0)
            page.screenshot(path=str(OUT / "1-signin-desktop.png"))
            check("one heading: Agent Generator", page.locator("h1").all_inner_texts() == ["Agent Generator"])
            check("no decorative emoji on the provider button", "\U0001F917" not in hf_button.inner_text())
            page.get_by_role("button", name="Sign in with email").click()
            check("email form opens for the owner", page.locator("#email").is_visible())
            check("opening the form puts the cursor in Email", page.evaluate("document.activeElement?.id") == "email")
            toggle = page.get_by_role("button", name="Show password")
            check("password toggle is labelled and 44 px", toggle.count() == 1 and (toggle.bounding_box() or {}).get("height", 0) >= 44)
            toggle.click()
            check("toggle shows the password and says so", page.locator("#password").get_attribute("type") == "text"
                  and toggle.get_attribute("aria-pressed") == "true")
            toggle.click()
            page.screenshot(path=str(OUT / "2-signin-email.png"))

            hf_button.click()
            page.wait_for_url(APP + "/**")
            page.wait_for_selector("nav", timeout=15000)
            s = session_of(page)
            user = s.get("user") or {}
            check("signed in through Hugging Face", s.get("authenticated") and user.get("provider") == "huggingface",
                  f"{user.get('username')} role={user.get('role')}")
            check("Hugging Face account is an ordinary user", user.get("role") == "user")
            q = fake.authorize_queries[-1]
            check("PKCE S256 + minimal scopes sent", q.get("code_challenge_method") == "S256" and q.get("scope") == "openid profile")
            page.wait_for_timeout(800)
            page.screenshot(path=str(OUT / "3-studio-hf-user.png"))
            page.goto(APP + "/create")
            page.wait_for_timeout(1200)
            page.screenshot(path=str(OUT / "4-create-hf-user.png"))
            check("create page opens for a Hugging Face user", "error" not in page.url)
            page.goto(APP + "/settings")
            page.wait_for_timeout(800)
            tabs = page.locator("body").inner_text()
            check("no admin-only Audit tab for users", "Audit" not in tabs)
            agents = page.evaluate("fetch('/api/v1/agents').then(r => r.status)")
            audit = page.evaluate("fetch('/api/v1/admin/audit').then(r => r.status)")
            check("user API works; admin API refused", agents == 200 and audit == 403, f"agents={agents} audit={audit}")

            # ── Connect Hugging Face models: a separate consent; billed to the user ──
            page.goto(APP + "/settings/models")
            page.get_by_text("Hugging Face models", exact=True).wait_for()
            body = page.locator("body").inner_text()
            check("models panel says requests are billed, not free", "not free" in body and "billed" in body)
            page.get_by_role("link", name="Connect Hugging Face models").click()
            page.wait_for_url(APP + "/settings/models**")
            page.get_by_text("Hugging Face models are connected.").wait_for(timeout=15000)
            q = fake.authorize_queries[-1]
            check("models consent asks for inference-api, with PKCE",
                  q.get("scope") == "openid profile inference-api" and q.get("code_challenge_method") == "S256")
            check("result marker leaves the address bar", "hf=" not in page.url, page.url)
            listing = page.evaluate("fetch('/api/v1/providers').then(r => r.text())")
            hf_conn = [c for c in json.loads(listing)["connections"] if c["kind"] == "huggingface"]
            check("one private Hugging Face connection; its token never comes back",
                  len(hf_conn) == 1 and hf_conn[0]["has_key"] and ROUTER_TOKEN not in listing,
                  hf_conn[0]["name"] if hf_conn else "none")
            row = page.locator(".ag-list-row").filter(has_text="Inference Providers")
            row.get_by_role("button", name="Test").click()
            row.get_by_text("working").wait_for(timeout=30000)
            check("the stored token reaches the router (live test passes)", True)
            page.screenshot(path=str(OUT / "3b-hf-models-connected.png"), full_page=True)
            page.goto(APP + "/create")
            page.wait_for_timeout(1200)
            options = page.evaluate("[...document.querySelectorAll('#mp-connection option')].map(o => o.textContent)")
            check("Create offers the Hugging Face connection", any("Inference Providers" in o for o in options), str(options))
            page.goto(APP + "/settings/models")
            page.get_by_role("button", name="Disconnect").click()
            page.get_by_role("dialog").get_by_role("button", name="Delete").click()
            page.get_by_role("link", name="Connect Hugging Face models").wait_for(timeout=10000)
            listing = page.evaluate("fetch('/api/v1/providers').then(r => r.json())")
            check("Disconnect deletes it", not [c for c in listing["connections"] if c["kind"] == "huggingface"])
            ctx.close()

            # ── the owner keeps email sign-in and admin ──
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page.goto(APP + "/")
            page.get_by_role("button", name="Sign in with email").click()
            page.fill("#email", OWNER_EMAIL)
            page.fill("#password", "not-the-password")
            page.get_by_role("button", name="Sign in", exact=True).click()
            page.get_by_role("alert").last.wait_for(timeout=15000)
            check("wrong password is announced and the email is kept", page.locator("#email").input_value() == OWNER_EMAIL,
                  page.get_by_role("alert").last.inner_text())
            page.fill("#password", OWNER_PASSWORD)
            page.get_by_role("button", name="Sign in", exact=True).click()
            page.wait_for_selector("nav", timeout=15000)
            s = session_of(page)
            check("owner signs in with email as admin", (s.get("user") or {}).get("role") == "admin")
            page.goto(APP + "/settings")
            page.wait_for_timeout(800)
            check("owner sees the Audit tab", "Audit" in page.locator("body").inner_text())
            ctx.close()

            # ── errors come back explained, and the marker leaves the address bar ──
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page.goto(APP + "/?auth_error=huggingface_cancelled")
            page.get_by_text("Hugging Face sign-in was cancelled.").wait_for()
            check("cancelled sign-in is explained", True)
            check("error marker removed from the address", "auth_error" not in page.url, page.url)
            page.screenshot(path=str(OUT / "5-signin-error.png"))
            page.goto(APP + "/guest")
            check("old /guest address leads to sign-in", urlsplit(page.url).path == "/", page.url)
            ctx.close()

            # ── phone ──
            ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                      is_mobile=True, has_touch=True)
            page = ctx.new_page()
            page.goto(APP + "/")
            page.get_by_role("link", name="Continue with Hugging Face").wait_for()
            box = page.get_by_role("link", name="Continue with Hugging Face").bounding_box()
            check("phone: button is touch-sized", box and box["height"] >= 44, str(box and round(box["height"])))
            overflow = page.evaluate("document.documentElement.scrollWidth > innerWidth")
            check("phone: no sideways scrolling", not overflow)
            page.screenshot(path=str(OUT / "6-signin-phone.png"))
            page.get_by_role("button", name="Sign in with email").click()
            page.wait_for_timeout(400)  # let the form's fade-in finish
            page.screenshot(path=str(OUT / "6a-signin-phone-email.png"))
            ctx.close()
            ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                      is_mobile=True, has_touch=True, color_scheme="dark")
            page = ctx.new_page()
            page.goto(APP + "/")
            page.get_by_role("link", name="Continue with Hugging Face").wait_for()
            check("dark theme follows the system", page.evaluate("document.documentElement.dataset.theme") == "dark")
            page.get_by_role("button", name="Sign in with email").click()
            page.wait_for_timeout(400)  # let the form's fade-in finish
            page.screenshot(path=str(OUT / "6b-signin-phone-dark.png"))
            ctx.close()

            # ── inside the Space page's frame (another site embeds the app) ──
            ctx = browser.new_context(viewport={"width": 1280, "height": 860})
            host_origin = f"http://localhost:{HOST_PORT}"

            def allow_test_host(route, request):
                # Harness only: the real header allows https://huggingface.co; allow this
                # host page instead, and keep every other header as the server sent it.
                headers = {**request.headers, "sec-fetch-dest": "iframe"}
                response = route.fetch(headers=headers)
                out = dict(response.headers)
                csp = out.get("content-security-policy", "")
                check("framed entry allows only huggingface.co", "frame-ancestors https://huggingface.co" in csp)
                out["content-security-policy"] = csp.replace(
                    "frame-ancestors https://huggingface.co", f"frame-ancestors {host_origin}")
                route.fulfill(response=response, headers=out)

            ctx.route(f"{APP}/", lambda route, request: allow_test_host(route, request)
                      if request.frame.parent_frame is not None else route.continue_())
            page = ctx.new_page()
            page.goto(f"{host_origin}/")
            frame = page.frame_locator("iframe")
            frame.get_by_role("link", name="Continue with Hugging Face").wait_for(timeout=15000)
            check("framed link says it opens a new tab", "opens in a new tab" in (frame.get_by_role("link", name="Continue with Hugging Face").text_content() or ""))
            check("framed page explains the new tab once", frame.get_by_text("Sign-in opens in a new tab.").count() == 1)
            check("framed page: no email form, no guest", frame.locator("#email").count() == 0
                  and "guest" not in frame.locator("body").inner_text().lower())
            page.screenshot(path=str(OUT / "7-framed-space-page.png"))
            with page.expect_popup() as pop:
                frame.get_by_role("link", name="Continue with Hugging Face").click()
            popup = pop.value
            popup.wait_for_url(APP + "/**")
            popup.wait_for_selector("nav", timeout=15000)
            s = session_of(popup)
            check("framed button opens the Studio signed in, in its own tab",
                  s.get("authenticated") and (s.get("user") or {}).get("username") == "grace-codes")
            popup.wait_for_timeout(800)
            popup.screenshot(path=str(OUT / "8-new-tab-studio.png"))
            ctx.close()
            browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=20)
        router.stop()
        fake.server.shutdown()
        host.shutdown()
    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
