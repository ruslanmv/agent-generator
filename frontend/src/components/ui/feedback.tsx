// Loading, empty, error and notice states. Every screen uses these so the app never shows
// a blank area or invented content while data is loading or missing.

import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { isApiError } from '@/api/client';
import { Icon, type IconName } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { friendlyError, type FriendlyError } from '@/lib/errors';
import { detailLines } from '@/lib/format';
import { projectInPath } from '@/lib/navigation';
import { tokens } from '@/styles/tokens';

export function Spinner({ size = 14, color = 'currentColor' }: { size?: number; color?: string }) {
  return (
    <span
      className="ag-spin"
      role="status"
      aria-label="Loading"
      style={{
        width: size,
        height: size,
        border: `1.5px solid ${color}`,
        borderTopColor: 'transparent',
        borderRadius: '50%',
        display: 'inline-block',
        flexShrink: 0,
      }}
    />
  );
}

export function Loading({ label = 'Loading…', padded = true }: { label?: string; padded?: boolean }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        color: tokens.muted,
        fontSize: 13,
        padding: padded ? '40px 0' : 0,
        justifyContent: padded ? 'center' : 'flex-start',
      }}
    >
      <Spinner /> {label}
    </div>
  );
}

export function EmptyState({
  icon = 'folder',
  title,
  children,
  action,
}: {
  icon?: IconName;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      style={{
        border: `1px dashed ${tokens.borderStrong}`,
        borderRadius: tokens.radiusLg,
        background: tokens.panel,
        padding: '40px 24px',
        textAlign: 'center',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 10,
      }}
    >
      <Icon name={icon} size={22} stroke={tokens.muted} />
      <div className="ag-h4">{title}</div>
      {children && <div className="ag-body" style={{ maxWidth: 460, color: tokens.ink3 }}>{children}</div>}
      {action && <div style={{ marginTop: 6 }}>{action}</div>}
    </div>
  );
}

/** What an error says, in plain words when its code has an explanation, and its technical facts. */
function useProblem(error: unknown): { message: string; friendly: FriendlyError | null; code: string | null; requestId: string | null; status: number | null } {
  const { pathname } = useLocation();
  const message = error instanceof Error ? error.message : String(error);
  const api = isApiError(error) ? error : null;
  const code = api?.code ?? null;
  return { message, friendly: friendlyError(code, projectInPath(pathname)), code, requestId: api?.requestId ?? null, status: api?.status ?? null };
}

/**
 * The error's original message, code and request id, folded away: what support or a log
 * search needs, without making the reader parse it first.
 */
function TechnicalDetails({ message, code, requestId, status, showMessage }: { message: string; code: string | null; requestId: string | null; status: number | null; showMessage: boolean }) {
  if (!code && !requestId && !showMessage) return null;
  return (
    <details className="ag-problem-details">
      <summary>Technical details</summary>
      <dl>
        {showMessage && (
          <>
            <dt>Message</dt>
            <dd>{message}</dd>
          </>
        )}
        {code && (
          <>
            <dt>Code</dt>
            <dd className="ag-mono">{code}</dd>
          </>
        )}
        {status !== null && status > 0 && (
          <>
            <dt>HTTP status</dt>
            <dd className="ag-mono">{status}</dd>
          </>
        )}
        {requestId && (
          <>
            <dt>Request id</dt>
            <dd className="ag-mono">{requestId}</dd>
          </>
        )}
      </dl>
    </details>
  );
}

function FriendlyText({ friendly }: { friendly: FriendlyError }) {
  return (
    <>
      <span className="ag-problem-title">{friendly.title}</span>
      {friendly.hint && <> {friendly.hint}</>}
      {friendly.action && (
        <>
          {' '}
          <Link to={friendly.action.to} className="ag-link ag-problem-action">
            {friendly.action.label} <Icon name="arrow" size={10} />
          </Link>
        </>
      )}
    </>
  );
}

/** A failed load, with the server's explanation and a retry button. */
export function ErrorState({ error, onRetry, title }: { error: unknown; onRetry?: () => void; title?: string }) {
  const { message, friendly, code, requestId, status } = useProblem(error);
  return (
    <div
      role="alert"
      style={{
        border: `1px solid color-mix(in srgb, ${tokens.err} 35%, transparent)`,
        background: tokens.errBg,
        borderRadius: tokens.radiusLg,
        padding: '16px 18px',
        display: 'flex',
        gap: 12,
        alignItems: 'flex-start',
      }}
    >
      <Icon name="warning" size={16} stroke={tokens.err} style={{ marginTop: 2 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="ag-h4" style={{ color: tokens.errFg }}>{title ?? "Couldn't load this"}</div>
        <div className="ag-body" style={{ marginTop: 4 }}>{friendly ? <FriendlyText friendly={friendly} /> : message}</div>
        <TechnicalDetails message={message} code={code} requestId={requestId} status={status} showMessage={Boolean(friendly)} />
      </div>
      {onRetry && (
        <Button size="sm" variant="ghost" onClick={onRetry}>
          <Icon name="refresh" size={13} /> Try again
        </Button>
      )}
    </div>
  );
}

/** A compact error line under a form or next to a button. */
export function InlineError({ error }: { error: unknown }) {
  if (!error) return null;
  return <InlineProblem error={error} />;
}

function InlineProblem({ error }: { error: unknown }) {
  const { message, friendly, code, requestId, status } = useProblem(error);
  const extra = isApiError(error) ? detailLines(error.details).filter((line) => !message.includes(line)) : [];
  return (
    <div role="alert" className="ag-problem" style={{ color: tokens.err, fontSize: 13, display: 'flex', gap: 6, alignItems: 'flex-start' }}>
      <Icon name="warning" size={13} stroke={tokens.err} style={{ marginTop: 2, flexShrink: 0 }} />
      <span style={{ minWidth: 0 }}>
        {friendly ? <FriendlyText friendly={friendly} /> : message}
        {extra.length > 0 && (
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {extra.slice(0, 8).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        <TechnicalDetails message={message} code={code && code !== 'validation_failed' ? code : null} requestId={requestId} status={status} showMessage={Boolean(friendly)} />
      </span>
    </div>
  );
}

type Tone = 'info' | 'ok' | 'warn' | 'err';

const TONES: Record<Tone, { bg: string; border: string; fg: string; icon: IconName }> = {
  info: { bg: tokens.accentHi, border: 'transparent', fg: tokens.accentDim, icon: 'info' },
  ok: { bg: tokens.okBg, border: 'transparent', fg: tokens.okFg, icon: 'check' },
  warn: { bg: tokens.warnBg, border: 'transparent', fg: tokens.warnFg, icon: 'warning' },
  err: { bg: tokens.errBg, border: 'transparent', fg: tokens.errFg, icon: 'warning' },
};

export function Notice({
  tone = 'info',
  title,
  children,
  action,
}: {
  tone?: Tone;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const t = TONES[tone];
  return (
    <div
      role={tone === 'err' ? 'alert' : 'status'}
      style={{
        background: t.bg,
        border: `1px solid ${t.border}`,
        color: t.fg,
        borderRadius: tokens.radius,
        padding: '12px 14px',
        display: 'flex',
        gap: 10,
        alignItems: 'flex-start',
        fontSize: 13,
        lineHeight: 1.5,
      }}
    >
      <Icon name={t.icon} size={15} stroke={t.fg} style={{ marginTop: 2, flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        {title && <div style={{ fontWeight: 600 }}>{title}</div>}
        {children}
      </div>
      {action}
    </div>
  );
}
