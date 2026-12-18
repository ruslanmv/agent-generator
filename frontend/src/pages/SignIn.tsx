import { useEffect, useState, type FormEvent } from 'react';
import { apiUrl } from '@/api/client';
import { auth } from '@/api/endpoints';
import { InlineError } from '@/components/ui/feedback';
import { useAction } from '@/lib/useAsync';
import { useSession } from '@/lib/session';
import { AccessLayout } from './Access';

/** Why a Hugging Face sign-in came back without a session (`?auth_error=` from the callback). */
const AUTH_ERRORS: Record<string, string> = {
  huggingface_cancelled: 'Hugging Face sign-in was cancelled.',
  huggingface_failed: "Hugging Face sign-in didn't complete. Try again.",
  signin_expired: 'That sign-in link expired or was opened in a different browser. Try again.',
  account_disabled: 'This account is disabled.',
  signup_disabled: 'New accounts are not being accepted on this server.',
  huggingface_not_configured: 'Hugging Face sign-in is not configured on this server.',
};

function takeAuthError(): string | null {
  const url = new URL(window.location.href);
  const code = url.searchParams.get('auth_error');
  if (!code) return null;
  return AUTH_ERRORS[code] ?? "Sign-in didn't complete. Try again.";
}

/** The address to come back to after signing in, without the error marker. */
function returnPath(): string {
  const url = new URL(window.location.href);
  url.searchParams.delete('auth_error');
  return url.pathname + url.search;
}

export function SignInPage() {
  const { session, login, register } = useSession();
  // Inside the Hugging Face Space page the app is embedded, and browsers do not keep
  // the session cookies of embedded pages: every way in opens the Studio in its own tab.
  const framed = window.self !== window.top;
  const [authError] = useState(takeAuthError);
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const huggingface = Boolean(session?.huggingface_enabled);
  // With Hugging Face sign-in, email is the owner's way in: one link away, not the headline.
  const [emailOpen, setEmailOpen] = useState(false);
  const showEmail = emailOpen || !huggingface;
  useEffect(() => {
    if (authError) window.history.replaceState(window.history.state, '', returnPath());
  }, [authError]);
  const submit = useAction(async () => {
    if (mode === 'register') await register(email.trim(), password, name.trim() || undefined);
    else await login(email.trim(), password);
  });
  const onSubmit = (event: FormEvent) => { event.preventDefault(); void submit.run(); };
  const github = session?.auth_mode === 'github';
  const next = returnPath();
  const newTab = framed ? { target: '_blank', rel: 'noopener noreferrer' } : {};
  const arrow = framed ? ' ↗' : '';

  const huggingfaceButton = huggingface && <a className="ag-access-button ag-access-hf" href={apiUrl(auth.huggingfaceLoginUrl(framed ? '/' : next))} {...newTab}>
    <span aria-hidden="true">🤗</span>Continue with Hugging Face{arrow}
  </a>;

  if (framed) {
    return <AccessLayout>
      <h1>Welcome to Agent Generator</h1>
      <p className="ag-access-lead">Build, run and own AI agents in a private workspace of your own.</p>
      <div className="ag-access-form">
        {huggingfaceButton || <a className="ag-access-button ag-access-primary" href="/" {...newTab}>Open Agent Generator{arrow}</a>}
      </div>
      {huggingface && <div className="ag-access-alt"><a className="ag-access-link" href="/" {...newTab}>Sign in with email{arrow}</a></div>}
      <p className="ag-access-note">Opens in a new tab, because browsers don't keep sign-ins inside embedded pages.</p>
    </AccessLayout>;
  }

  return <AccessLayout>
    <h1>{mode === 'register' ? 'Create your account' : 'Welcome to Agent Generator'}</h1>
    <p className="ag-access-lead">{mode === 'register' ? 'Start your own agent workspace.' : 'Build, run and own AI agents in a private workspace of your own.'}</p>
    <InlineError error={authError} />
    {huggingface && !github && <div className="ag-access-form">{huggingfaceButton}</div>}
    {github ? <div className="ag-access-form">
      {session?.github_enabled ? <a className="ag-access-button ag-access-primary" href={apiUrl(auth.githubLoginUrl(next))}>Continue with GitHub</a> : <InlineError error="GitHub sign-in is selected but not configured on this server." />}
      {huggingfaceButton}
    </div> : showEmail ? <>
      {huggingface && <div className="ag-access-separator"><span>or with email</span></div>}
      <form onSubmit={onSubmit} className="ag-access-form">
        {mode === 'register' && <div className="ag-access-field"><label htmlFor="name">Name (optional)</label><input id="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={80} /></div>}
        <div className="ag-access-field"><label htmlFor="email">Email</label><input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" placeholder="you@company.com" /></div>
        <div className="ag-access-field"><label htmlFor="password">Password</label><div className="ag-access-password"><input id="password" type={showPassword ? 'text' : 'password'} required minLength={mode === 'register' ? 10 : undefined} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} /><button type="button" className="ag-access-link" aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>{showPassword ? 'Hide' : 'Show'}</button></div>{mode === 'register' && <span className="ag-access-note">At least 10 characters.</span>}</div>
        <InlineError error={submit.error} />
        <button className={huggingface ? 'ag-access-button' : 'ag-access-button ag-access-primary'} type="submit" disabled={submit.busy}>{submit.busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}</button>
        {session?.signup_allowed && <button type="button" className="ag-access-link" onClick={() => { submit.clearError(); setMode(mode === 'login' ? 'register' : 'login'); }}>{mode === 'login' ? 'New here? Create an account' : 'Already have an account? Sign in'}</button>}
      </form>
    </> : <div className="ag-access-alt"><button type="button" className="ag-access-link" onClick={() => setEmailOpen(true)}>Sign in with email</button></div>}
    {huggingface && <p className="ag-access-privacy"><strong>Private by default</strong>From Hugging Face, this app keeps only your account ID, username and avatar. Other users can't see your agents, documents or keys.</p>}
  </AccessLayout>;
}
