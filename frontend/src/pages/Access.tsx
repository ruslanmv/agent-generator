import { useState, type FormEvent, type ReactNode } from 'react';
import { AgentGeneratorMark } from '@/components/icons/Logo';
import { InlineError } from '@/components/ui/feedback';
import { useAction } from '@/lib/useAsync';
import './access.css';

export const guestAvailable = import.meta.env.AG_BUILD_CHANNEL === 'hf';
const starters = [
  ['document-assistant', 'Document assistant', 'Answers from documents'],
  ['research-assistant', 'Research assistant', 'Sourced briefings'],
  ['data-analyst', 'Data analyst', 'Insights from CSV files'],
  ['customer-support-assistant', 'Customer support', 'Helpdesk and escalation'],
];

export function AccessLayout({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return <main className="ag-access">
    <header className="ag-access-brand"><AgentGeneratorMark size={36} /><span>Agent Generator</span></header>
    <section className={wide ? 'ag-access-card ag-access-wide' : 'ag-access-card'}>{children}</section>
    <footer className="ag-access-footer">Build AI agents. Own your code. Run anywhere.<br />
      <a href="https://github.com/ruslanmv/agent-generator" target="_blank" rel="noopener noreferrer">Open source on GitHub ↗</a>
    </footer>
  </main>;
}

export function GuestBuilder({ back }: { back: ReactNode }) {
  const [template, setTemplate] = useState('');
  const [prompt, setPrompt] = useState('');
  const [result, setResult] = useState<{ hash: string; size: number } | null>(null);
  const generate = useAction(async () => {
    setResult(null);
    const res = await fetch('/guest/generate', { method: 'POST', credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template, prompt: template ? '' : prompt.trim() }) });
    if (!res.ok) {
      const body = await res.json().catch(() => null) as { error?: string } | null;
      throw new Error(body?.error || 'Generation failed. Please try again.');
    }
    const hash = res.headers.get('X-Agent-Spec-Hash');
    if (!hash || !res.headers.get('Content-Type')?.startsWith('application/zip')) throw new Error('No validated project returned.');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = 'agent-project.zip';
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    setResult({ hash, size: blob.size });
  });
  const choose = (id: string) => { setTemplate(id); setResult(null); generate.clearError(); };
  const submit = (event: FormEvent) => { event.preventDefault(); if (!generate.busy && (template || prompt.trim())) void generate.run(); };
  return <>
    <div className="ag-access-topline"><span className="ag-access-tag">Guest workspace</span>{back}</div>
    <h1>What will you build today?</h1>
    <p className="ag-access-lead">Describe an agent or choose a template. Generate a real Python project and run it with your own model.</p>
    <form className="ag-access-form" onSubmit={submit}>
      <label htmlFor="guest-prompt">Describe your agent</label>
      <textarea id="guest-prompt" rows={4} maxLength={1500} disabled={generate.busy} required={!template}
        placeholder="Build an assistant that summarizes research and cites its sources."
        value={prompt} onChange={(event) => { setPrompt(event.target.value); choose(''); }} />
      <div className="ag-access-label">Or start with a template</div>
      <div className="ag-access-templates">
        {starters.map(([id, title, detail]) => <button key={id} type="button" className="ag-access-template"
          aria-pressed={template === id} disabled={generate.busy} onClick={() => choose(template === id ? '' : id)}>
          <strong>{title}</strong><span>{detail}</span>
        </button>)}
      </div>
      <InlineError error={generate.error} />
      <button type="submit" className="ag-access-button ag-access-primary" disabled={generate.busy || (!template && !prompt.trim())}>
        {generate.busy ? 'Generating and validating…' : 'Generate & download project'}
      </button>
    </form>
    {result && <div className="ag-access-result" role="status"><strong>Project generated successfully</strong>
      <span>{Math.ceil(result.size / 1024)} KB · Static validation passed</span><code>{result.hash}</code>
      <span>Open the downloaded README to configure your model and run the project.</span></div>}
    <p className="ag-access-note">No account or model key needed. Guest projects are not saved or executed on this server. Do not enter credentials or sensitive information.</p>
  </>;
}

// This public entry never mounts the session provider or requests owner data.
// The same React bundle and components are used in both access modes.
export function PublicAccessPage() {
  const framed = window.self !== window.top;
  const [guest, setGuest] = useState(window.location.pathname.replace(/\/$/, '') === '/guest');
  const login = <a className="ag-access-link" href="/" target={framed ? '_blank' : undefined}
    rel={framed ? 'noopener noreferrer' : undefined}>Administrator sign in {framed ? '↗' : ''}</a>;
  return <AccessLayout wide={guest}>{guest ? <GuestBuilder back={login} /> : <>
    <h1>Welcome to Agent Generator</h1>
    <p className="ag-access-lead">Create, control and own your AI agents.</p>
    <a className="ag-access-button ag-access-primary" href="/" target="_blank" rel="noopener noreferrer">Sign in as administrator ↗</a>
    <div className="ag-access-separator"><span>or</span></div>
    <button className="ag-access-button" type="button" onClick={() => setGuest(true)}>Continue as guest</button>
    <p className="ag-access-note">Administrator sign-in opens outside the Hugging Face frame to protect your session. Guest generation stays here.</p>
  </>}</AccessLayout>;
}
