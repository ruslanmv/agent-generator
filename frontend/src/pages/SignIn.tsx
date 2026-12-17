// Sign in or create an account (password mode), or continue with GitHub (github mode).
// Local mode never shows this screen: the server runs for one person on this computer.

import { useState, type FormEvent } from 'react';
import { apiUrl } from '@/api/client';
import { auth } from '@/api/endpoints';
import { AgentGeneratorMark } from '@/components/icons/Logo';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { InlineError } from '@/components/ui/feedback';
import { Field } from '@/components/ui/forms';
import { useAction } from '@/lib/useAsync';
import { useSession } from '@/lib/session';
import { tokens } from '@/styles/tokens';

export function SignInPage() {
  const { session, login, register } = useSession();
  const [mode, setMode] = useState<'login' | 'register'>(session?.signup_allowed ? 'login' : 'login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');

  const submit = useAction(async () => {
    if (mode === 'register') await register(email.trim(), password, name.trim() || undefined);
    else await login(email.trim(), password);
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submit.run();
  };

  const github = session?.auth_mode === 'github';
  const guestAvailable = import.meta.env.AG_BUILD_CHANNEL === 'hf';
  const next = window.location.pathname + window.location.search;

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '32px 16px', background: 'linear-gradient(145deg, #edf2ff 0%, #f7f8fb 55%, #fff 100%)' }}>
      <div style={{ width: '100%', maxWidth: 440, background: '#fff', border: `1px solid ${tokens.border}`, padding: 'clamp(24px, 5vw, 40px)', borderRadius: 20, boxShadow: '0 20px 60px #17203312' }}>
        <div className="ag-row" style={{ gap: 12, marginBottom: 24 }}>
          <AgentGeneratorMark size={34} />
          <div>
            <div style={{ fontWeight: 700, fontSize: 17 }}>Agent Generator</div>
            <div className="ag-small">Build AI agents. Own your code. Run anywhere.</div>
          </div>
        </div>

        {github ? (
          <div className="ag-stack">
            <div className="ag-h3">Sign in</div>
            {session?.github_enabled ? (
              <a href={apiUrl(auth.githubLoginUrl(next))}>
                <Button variant="solid" style={{ width: '100%' }}>Continue with GitHub</Button>
              </a>
            ) : (
              <InlineError error="GitHub sign-in is selected but not configured on this server (AG_GITHUB_CLIENT_ID)." />
            )}
          </div>
        ) : (
          <form onSubmit={onSubmit} className="ag-stack">
            <h1 style={{ fontSize: 28, lineHeight: 1.15, letterSpacing: '-0.04em', margin: '8px 0' }}>{mode === 'login' ? 'Welcome back' : 'Create your account'}</h1>
            <p className="ag-small" style={{ margin: 0 }}>Sign in to your private agent workspace.</p>
            {mode === 'register' && (
              <Field label="Name (optional)" htmlFor="name">
                <Input id="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={80} />
              </Field>
            )}
            <Field label="Email" htmlFor="email">
              <Input
                id="email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
              />
            </Field>
            <Field
              label="Password"
              htmlFor="password"
              hint={mode === 'register' ? 'At least 10 characters.' : undefined}
            >
              <Input
                id="password"
                type="password"
                required
                minLength={mode === 'register' ? 10 : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              />
            </Field>
            <InlineError error={submit.error} />
            <Button type="submit" variant="primary" disabled={submit.busy} style={{ width: '100%' }}>
              {submit.busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
            </Button>
            {session?.signup_allowed && (
              <button
                type="button"
                onClick={() => {
                  submit.clearError();
                  setMode(mode === 'login' ? 'register' : 'login');
                }}
                style={{ background: 'none', border: 'none', color: tokens.accent, cursor: 'pointer', fontSize: 13 }}
              >
                {mode === 'login' ? 'New here? Create an account' : 'Already have an account? Sign in'}
              </button>
            )}
          </form>
        )}
        {guestAvailable && (
          <div className="ag-stack" style={{ borderTop: `1px solid ${tokens.border}`, marginTop: 24, paddingTop: 20 }}>
            <a href="/guest" style={{ display: 'block', textAlign: 'center', textDecoration: 'none', border: `1px solid ${tokens.borderStrong}`, borderRadius: 10, padding: 12, color: tokens.ink, fontWeight: 600 }}>
              Continue as guest
            </a>
            <p className="ag-small" style={{ textAlign: 'center', margin: 0 }}>Generate and download an agent without an account. No hosted execution in guest mode.</p>
          </div>
        )}
      </div>
    </div>
  );
}
