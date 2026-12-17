"""Public, stateless agent generation for the Hugging Face preview.

No authentication tokens, account creation, database access, model calls,
network tools, uploads, publishing or server-side agent execution. The guest
can download the real validated project and run it on their own machine.
"""
from __future__ import annotations

import asyncio
import html
import io
import json
import secrets
import time
import zipfile
from collections import deque

from fastapi import Request
from fastapi.responses import HTMLResponse, JSONResponse, Response

from agent_generator.application.runtime_planning import plan_with_rules
from agent_generator.application.runtime_project import build_runtime_project, spec_hash
from agent_generator.starter_templates import STARTER_TEMPLATES, instantiate
from app.settings import get_settings

MAX_BODY = 8192
MAX_PROMPT = 1500
MAX_REQUESTS_PER_MINUTE = 30
_attempts: deque[float] = deque()
_busy = asyncio.Lock()


def guest_headers(nonce: str | None = None) -> dict[str, str]:
    policy = "default-src 'none'; frame-ancestors https://huggingface.co; base-uri 'none'; form-action 'none'"
    if nonce:
        policy += f"; style-src 'nonce-{nonce}'; script-src 'nonce-{nonce}'; connect-src 'self'"
    return {
        "Content-Security-Policy": policy,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    }


_PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent Generator | Build your own AI</title>
<style nonce="__NONCE__">
:root{color-scheme:light dark;--bg:#f7f8fb;--paper:#fff;--ink:#172033;--muted:#526079;--line:#dce1ea;--blue:#1748df;--wash:#edf2ff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.6 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}a{color:inherit}button,input,textarea,select{font:inherit}button,a,input,textarea,select{outline-offset:4px}button{cursor:pointer}button:disabled{opacity:.55;cursor:wait}
nav{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:20px clamp(20px,5vw,72px);border-bottom:1px solid var(--line);background:var(--paper)}.brand{display:flex;align-items:center;gap:10px;font-weight:700;letter-spacing:-.03em}.mark{background:#172033;color:#91acff;border-radius:9px;width:36px;height:36px;display:grid;place-items:center;font-size:23px;font-weight:800}.navlink{font-weight:600;text-decoration:none}
main{max-width:1120px;margin:auto;padding:clamp(28px,6vw,80px) 24px 36px}.eyebrow{font-size:12px;font-weight:700;letter-spacing:.13em;text-transform:uppercase;color:var(--blue)}h1{font-size:clamp(34px,5vw,58px);line-height:1.08;letter-spacing:-.055em;margin:12px 0 16px;max-width:720px}h2{font-size:22px;letter-spacing:-.035em;margin:0 0 10px}p{margin:0 0 14px}.lead{color:var(--muted);max-width:640px;font-size:17px}.layout{display:grid;grid-template-columns:1.5fr 1fr;gap:22px;margin-top:30px}.panel{background:var(--paper);border:1px solid var(--line);border-radius:20px;padding:clamp(20px,3vw,32px);box-shadow:0 12px 32px #101a3010}.stack{display:grid;gap:12px}.small{font-size:13px;color:var(--muted)}.btn{display:block;width:100%;text-align:center;text-decoration:none;border:1px solid var(--line);border-radius:10px;padding:12px 16px;font-weight:650;background:var(--paper);color:var(--ink)}.primary{background:var(--blue);border-color:var(--blue);color:white}.tag{display:inline-block;background:var(--wash);color:var(--blue);padding:4px 10px;font-size:12px;border-radius:20px;font-weight:650}label{font-weight:600;display:block;margin:12px 0 6px}textarea,select{width:100%;padding:12px;border:1px solid var(--line);background:var(--bg);color:var(--ink);border-radius:10px}textarea{min-height:110px;resize:vertical}.features{display:grid;gap:12px;margin:20px 0}.feature{border-top:1px solid var(--line);padding-top:12px}.feature strong{display:block}.note{border-top:1px solid var(--line);padding-top:15px;margin-top:18px}.status{white-space:pre-wrap;overflow-wrap:anywhere;min-height:24px;margin-top:12px}footer{max-width:1120px;margin:auto;padding:10px 24px 30px;color:var(--muted);font-size:13px;display:flex;gap:16px;flex-wrap:wrap}
@media(max-width:720px){.layout{grid-template-columns:1fr}nav{padding:14px 18px}.panel{border-radius:14px}main{padding-top:28px}.lead{font-size:15px}}@media(prefers-color-scheme:dark){:root{--bg:#111827;--paper:#1b2537;--ink:#f2f5fc;--muted:#b3bfd3;--line:#344159;--blue:#90abff;--wash:#273757}.primary{background:#315cda;border-color:#315cda}.mark{background:#0d1421}}
</style></head><body>
<nav><div class="brand"><span class="mark" aria-hidden="true">A</span> Agent Generator</div>
<a class="navlink" href="__LOGIN__" target="_blank" rel="noopener noreferrer">Sign in &#8599;</a></nav>
<main><div class="eyebrow">Universal AI agent development</div>
<h1>What will you build today?</h1>
<p class="lead">Design AI agents, generate portable Python projects and keep control of your code. Start with a description or a ready-to-use template.</p>
<div class="layout"><section class="panel" aria-labelledby="guest-title">
<span class="tag">No account required</span><h2 id="guest-title">Continue as guest</h2>
<p class="small">Try the real deterministic generator. No model key or sign-in required to generate code.</p>
<form id="builder" class="stack">
<div><label for="template">Starting point</label><select id="template">
<option value="">Describe your own agent</option>
<option value="document-assistant">Document assistant</option>
<option value="research-assistant">Research assistant</option>
<option value="data-analyst">Data analyst</option>
<option value="customer-support-assistant">Customer support assistant</option>
</select></div>
<div id="prompt-field"><label for="prompt">What should your agent do?</label>
<textarea id="prompt" maxlength="1500" placeholder="Build an assistant that summarizes research and cites its sources."></textarea></div>
<button class="btn primary" type="submit" id="generate">Generate &amp; download project</button>
</form>
<p id="status" class="status small" role="status" aria-live="polite"></p>
<p class="small note">Guest mode generates validated source code, not simulated AI answers. Run the downloaded project with your own model and follow its README. Nothing is saved to a shared workspace; do not enter credentials or sensitive information.</p>
</section>
<aside class="panel" aria-labelledby="workspace-title"><div class="eyebrow">Private workspace</div>
<h2 id="workspace-title">Sign in to your workspace</h2>
<p class="small">For authorized accounts, use the full Agent Generator Studio.</p>
<a class="btn" href="__LOGIN__" target="_blank" rel="noopener noreferrer">Sign in securely &#8599;</a>
<div class="features">
<div class="feature"><strong>Build</strong><span class="small">Configure agents, tools and model connections.</span></div>
<div class="feature"><strong>Control</strong><span class="small">Review specifications, permissions and approvals.</span></div>
<div class="feature"><strong>Run &amp; export</strong><span class="small">Execute approved agents and own the generated code.</span></div>
</div><p class="small">Private sign-in opens outside the Hugging Face frame to protect account sessions.</p></aside></div>
</main><footer><span>Build AI agents. Own your code. Run anywhere.</span><a href="https://github.com/ruslanmv/agent-generator" target="_blank" rel="noopener noreferrer">Open source on GitHub</a></footer>
<script nonce="__NONCE__">
const form=document.getElementById('builder'), template=document.getElementById('template'), prompt=document.getElementById('prompt'), field=document.getElementById('prompt-field'), button=document.getElementById('generate'), status=document.getElementById('status');
function sync(){field.hidden=!!template.value;prompt.required=!template.value;}
template.addEventListener('change',sync);sync();
form.addEventListener('submit',async e=>{
e.preventDefault();button.disabled=true;status.textContent='Generating and validating your project…';
try{
 const res=await fetch('/guest/generate',{method:'POST',credentials:'omit',headers:{'Content-Type':'application/json'},body:JSON.stringify({template:template.value,prompt:template.value?'':prompt.value.trim()})});
 if(!res.ok){const data=await res.json().catch(()=>({}));throw new Error(data.error||'Generation failed. Please try again.');}
 const blob=await res.blob(), url=URL.createObjectURL(blob), a=document.createElement('a');
 a.href=url;a.download='agent-project.zip';document.body.appendChild(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(url),30000);
 status.textContent='Project generated and downloaded. Open README.md to configure your model and run it. Static validation passed; the agent has not been executed here.';
}catch(err){status.textContent=err.message||'Unable to generate your project.';}finally{button.disabled=false;}
});
</script></body></html>"""


def guest_page() -> HTMLResponse:
    nonce = secrets.token_urlsafe(24)
    login = html.escape(get_settings().public_url.rstrip("/") + "/", quote=True)
    return HTMLResponse(
        _PAGE.replace("__NONCE__", nonce).replace("__LOGIN__", login),
        headers=guest_headers(nonce),
    )


def guest_error(message: str, status: int) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status, headers=guest_headers())


async def _read_body(request: Request) -> dict:
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_BODY:
            raise ValueError("Request too large")
        data.extend(chunk)
    value = json.loads(data)
    if not isinstance(value, dict) or set(value) != {"template", "prompt"}:
        raise ValueError("Invalid request")
    return value


def _generate(template: str, prompt: str) -> tuple[bytes, str]:
    if template:
        spec = instantiate(template, model="")
    else:
        outcome = plan_with_rules(prompt)
        if not outcome.runnable:
            raise ValueError("Invalid agent")
        spec = outcome.spec
    bundle = build_runtime_project(spec)
    if not bundle.valid:
        raise ValueError("Validation failed")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for file in sorted(bundle.files, key=lambda item: item.path):
            entry = zipfile.ZipInfo("agent-project/" + file.path, (1980, 1, 1, 0, 0, 0))
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o644 << 16
            archive.writestr(entry, file.content)
    return buffer.getvalue(), spec_hash(spec)


async def guest_generate(request: Request) -> Response:
    # Only the public Space origin may submit from a browser. No cookies,
    # bearer tokens, account privileges or operator credentials are consumed.
    if request.headers.get("origin", "").rstrip("/") != get_settings().public_url.rstrip("/"):
        return guest_error("Request origin not allowed.", 403)
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        return guest_error("Use JSON.", 415)
    now = time.monotonic()
    while _attempts and now - _attempts[0] >= 60:
        _attempts.popleft()
    if len(_attempts) >= MAX_REQUESTS_PER_MINUTE or _busy.locked():
        return guest_error("Guest generator is busy. Please try again shortly.", 429)
    _attempts.append(now)
    async with _busy:
        try:
            body = await asyncio.wait_for(_read_body(request), timeout=5)
            template, prompt = body["template"], body["prompt"]
            if not isinstance(template, str) or not isinstance(prompt, str):
                raise ValueError("Invalid input")
            if template not in STARTER_TEMPLATES and template != "":
                raise ValueError("Unknown template")
            if len(prompt) > MAX_PROMPT or (not template and not prompt.strip()):
                raise ValueError("Invalid prompt")
        except (ValueError, UnicodeError, TimeoutError):
            return guest_error("Choose a template or describe an agent in 1–1500 characters.", 400)
        try:
            data, digest = await asyncio.to_thread(_generate, template, prompt.strip())
        except Exception:
            # Do not expose exception details or user prompt in logs or responses.
            return guest_error("Could not generate a validated project. Try a different description.", 422)
    return Response(
        data,
        media_type="application/zip",
        headers={**guest_headers(), "Content-Disposition": 'attachment; filename="agent-project.zip"',
                 "X-Agent-Spec-Hash": digest},
    )
