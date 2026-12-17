import { useState, type FormEvent } from 'react';
import { apiUrl } from '@/api/client';
import { auth } from '@/api/endpoints';
import { InlineError } from '@/components/ui/feedback';
import { useAction } from '@/lib/useAsync';
import { useSession } from '@/lib/session';
import { AccessLayout, GuestBuilder, guestAvailable } from './Access';

export function SignInPage() {
  const { session, login, register } = useSession();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [guest, setGuest] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const submit = useAction(async () => {
    if (mode === 'register') await register(email.trim(), password, name.trim() || undefined);
    else await login(email.trim(), password);
  });
  const onSubmit = (event: FormEvent) => { event.preventDefault(); void submit.run(); };
  const github = session?.auth_mode === 'github';
  const next = window.location.pathname + window.location.search;
  return <AccessLayout wide={guest}>{guest ? <GuestBuilder back={<button type="button" className="ag-access-link" onClick={() => setGuest(false)}>Sign in</button>} /> : <>
    <h1>{mode === 'register' ? 'Create your account' : 'Welcome to Agent Generator'}</h1>
    <p className="ag-access-lead">{mode === 'register' ? 'Start your own agent workspace.' : 'Sign in to your private agent workspace.'}</p>
    {github ? <div className="ag-access-form">
      {session?.github_enabled ? <a className="ag-access-button ag-access-primary" href={apiUrl(auth.githubLoginUrl(next))}>Continue with GitHub</a> : <InlineError error="GitHub sign-in is selected but not configured on this server." />}
    </div> : <form onSubmit={onSubmit} className="ag-access-form">
      {mode === 'register' && <div className="ag-access-field"><label htmlFor="name">Name (optional)</label><input id="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={80} /></div>}
      <div className="ag-access-field"><label htmlFor="email">Email</label><input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" placeholder="you@company.com" /></div>
      <div className="ag-access-field"><label htmlFor="password">Password</label><div className="ag-access-password"><input id="password" type={showPassword ? 'text' : 'password'} required minLength={mode === 'register' ? 10 : undefined} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} /><button type="button" className="ag-access-link" aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>{showPassword ? 'Hide' : 'Show'}</button></div>{mode === 'register' && <span className="ag-access-note">At least 10 characters.</span>}</div>
      <InlineError error={submit.error} />
      <button className="ag-access-button ag-access-primary" type="submit" disabled={submit.busy}>{submit.busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}</button>
      {session?.signup_allowed && <button type="button" className="ag-access-link" onClick={() => { submit.clearError(); setMode(mode === 'login' ? 'register' : 'login'); }}>{mode === 'login' ? 'New here? Create an account' : 'Already have an account? Sign in'}</button>}
    </form>}
    {guestAvailable && <><div className="ag-access-separator"><span>or</span></div><button type="button" className="ag-access-button" disabled={submit.busy} onClick={() => { setPassword(''); setShowPassword(false); submit.clearError(); setGuest(true); }}>Continue as guest</button><p className="ag-access-note">Try agent generation without an account. No hosted execution in guest mode.</p></>}
  </>}</AccessLayout>;
}
