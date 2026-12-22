import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiUrl } from '@/api/client';
import { auth } from '@/api/endpoints';
import { Icon } from '@/components/icons/Icon';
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

/** Marks a link that opens a new tab, for sight and for screen readers. */
function NewTab() {
  return (
    <>
      <span aria-hidden="true"> ↗</span>
      <span className="ag-sr-only"> (opens in a new tab)</span>
    </>
  );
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
  // Set while the browser leaves for a provider, so the button shows that something happens.
  const [leaving, setLeaving] = useState<'huggingface' | 'github' | null>(null);
  const huggingface = Boolean(session?.huggingface_enabled);
  const github = session?.auth_mode === 'github';
  // With Hugging Face sign-in, email is the owner's way in: one tap away, not the headline.
  const [emailOpen, setEmailOpen] = useState(false);
  const showEmail = !github && (emailOpen || !huggingface);
  const firstField = useRef<HTMLInputElement>(null);
  const revealed = useRef(false);

  useEffect(() => {
    if (authError) window.history.replaceState(window.history.state, '', returnPath());
  }, [authError]);
  // Coming back with the browser's Back button restores the page as it was left.
  useEffect(() => {
    const reset = (event: PageTransitionEvent) => event.persisted && setLeaving(null);
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, []);
  // Opening the email form (or switching between sign-in and sign-up) puts the cursor in it.
  useEffect(() => {
    if (!revealed.current) return;
    firstField.current?.focus();
  }, [emailOpen, mode]);

  const submit = useAction(async () => {
    if (mode === 'register') await register(email.trim(), password, name.trim() || undefined);
    else await login(email.trim(), password);
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (submit.busy) return;
    void submit.run();
  };
  const switchMode = () => {
    revealed.current = true;
    submit.clearError();
    setMode(mode === 'login' ? 'register' : 'login');
  };
  const next = returnPath();
  const newTab = framed ? { target: '_blank', rel: 'noopener noreferrer' } : {};

  const huggingfaceButton = huggingface && (
    <a
      className="ag-access-btn ag-access-provider"
      href={apiUrl(auth.huggingfaceLoginUrl(framed ? '/' : next))}
      aria-busy={leaving === 'huggingface' || undefined}
      onClick={() => !framed && setLeaving('huggingface')}
      {...newTab}
    >
      {leaving === 'huggingface' ? 'Opening Hugging Face…' : 'Continue with Hugging Face'}
      {framed && <NewTab />}
    </a>
  );

  if (framed) {
    return (
      <AccessLayout>
        <div className="ag-access-actions">
          {huggingfaceButton || (
            <a className="ag-access-btn ag-access-primary" href="/" {...newTab}>
              Open Agent Generator
              <NewTab />
            </a>
          )}
          {huggingface && (
            <a className="ag-access-btn ag-access-secondary" href="/" {...newTab}>
              Sign in with email
              <NewTab />
            </a>
          )}
        </div>
        <p className="ag-access-note ag-access-center">Sign-in opens in a new tab.</p>
      </AccessLayout>
    );
  }

  const registering = mode === 'register';
  const formTitle = registering ? 'Create an account' : huggingface ? null : 'Sign in';

  return (
    <AccessLayout>
      {authError && (
        <div className="ag-access-error">
          <InlineError error={authError} />
        </div>
      )}

      {github ? (
        <div className="ag-access-actions">
          {session?.github_enabled ? (
            <a
              className="ag-access-btn ag-access-provider"
              href={apiUrl(auth.githubLoginUrl(next))}
              aria-busy={leaving === 'github' || undefined}
              onClick={() => setLeaving('github')}
            >
              {leaving === 'github' ? 'Opening GitHub…' : 'Continue with GitHub'}
            </a>
          ) : (
            <InlineError error="GitHub sign-in is selected but not configured on this server." />
          )}
          {huggingfaceButton}
        </div>
      ) : (
        huggingface && (
          <div className="ag-access-actions">
            {huggingfaceButton}
            {!showEmail && (
              <button
                type="button"
                className="ag-access-btn ag-access-secondary"
                aria-expanded={false}
                aria-controls="ag-access-email"
                onClick={() => {
                  revealed.current = true;
                  setEmailOpen(true);
                }}
              >
                Sign in with email
              </button>
            )}
          </div>
        )
      )}

      {showEmail && (
        <form id="ag-access-email" onSubmit={onSubmit} className="ag-access-form ag-access-reveal" noValidate={false}>
          {huggingface && (
            <div className="ag-access-separator" role="presentation">
              <span>or</span>
            </div>
          )}
          {formTitle && <h2 className="ag-access-subtitle">{formTitle}</h2>}
          {registering && (
            <div className="ag-access-field">
              <label htmlFor="name">
                Name <span className="ag-access-optional">(optional)</span>
              </label>
              <input
                id="name"
                ref={firstField}
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                autoCapitalize="words"
                enterKeyHint="next"
                maxLength={80}
              />
            </div>
          )}
          <div className="ag-access-field">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              ref={registering ? undefined : firstField}
              type="email"
              inputMode="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete={registering ? 'email' : 'username'}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              placeholder="you@company.com"
            />
          </div>
          <div className="ag-access-field">
            <label htmlFor="password">Password</label>
            <div className="ag-access-password">
              <input
                id="password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={registering ? 10 : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={registering ? 'new-password' : 'current-password'}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="go"
                aria-describedby={registering ? 'password-hint' : undefined}
              />
              <button
                type="button"
                className="ag-access-toggle"
                aria-label="Show password"
                aria-pressed={showPassword}
                aria-controls="password"
                onClick={() => setShowPassword(!showPassword)}
              >
                <Icon name={showPassword ? 'eye-off' : 'eye'} size={18} />
              </button>
            </div>
            {registering && (
              <span id="password-hint" className="ag-access-hint">
                At least 10 characters.
              </span>
            )}
          </div>
          <InlineError error={submit.error} />
          <button className="ag-access-btn ag-access-primary" type="submit" disabled={submit.busy} aria-busy={submit.busy || undefined}>
            {submit.busy ? (registering ? 'Creating account…' : 'Signing in…') : registering ? 'Create account' : 'Sign in'}
          </button>
          {session?.signup_allowed && (
            <p className="ag-access-switch">
              {registering ? 'Already have an account?' : 'New here?'}{' '}
              <button type="button" className="ag-access-link" onClick={switchMode}>
                {registering ? 'Sign in' : 'Create an account'}
              </button>
            </p>
          )}
        </form>
      )}

      {huggingface && (
        <p className="ag-access-note ag-access-center">
          Hugging Face shares only your username and avatar with this app. Your agents, documents and keys stay private.
        </p>
      )}
    </AccessLayout>
  );
}
