// Loading, empty, error and notice states. Every screen uses these so the app never shows
// a blank area or invented content while data is loading or missing.

import type { ReactNode } from 'react';
import { isApiError } from '@/api/client';
import { Icon, type IconName } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { detailLines } from '@/lib/format';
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

/** A failed load, with the server's explanation and a retry button. */
export function ErrorState({ error, onRetry, title }: { error: unknown; onRetry?: () => void; title?: string }) {
  const message = error instanceof Error ? error.message : String(error);
  const requestId = isApiError(error) ? error.requestId : null;
  return (
    <div
      role="alert"
      style={{
        border: `1px solid ${tokens.err}`,
        background: '#fff1f1',
        padding: '16px 18px',
        display: 'flex',
        gap: 12,
        alignItems: 'flex-start',
      }}
    >
      <Icon name="warning" size={16} stroke={tokens.err} style={{ marginTop: 2 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="ag-h4" style={{ color: '#a2191f' }}>{title ?? "Couldn't load this"}</div>
        <div className="ag-body" style={{ marginTop: 4 }}>{message}</div>
        {requestId && (
          <div className="ag-small ag-mono" style={{ marginTop: 6 }}>
            request id {requestId}
          </div>
        )}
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
  const message = error instanceof Error ? error.message : String(error);
  const code = isApiError(error) ? error.code : null;
  const extra = isApiError(error) ? detailLines(error.details).filter((line) => !message.includes(line)) : [];
  return (
    <div role="alert" style={{ color: tokens.err, fontSize: 13, display: 'flex', gap: 6, alignItems: 'flex-start' }}>
      <Icon name="warning" size={13} stroke={tokens.err} style={{ marginTop: 2, flexShrink: 0 }} />
      <span>
        {message}
        {code && code !== 'validation_failed' && (
          <span className="ag-mono" style={{ color: tokens.muted, marginLeft: 6, fontSize: 11 }}>
            {code}
          </span>
        )}
        {extra.length > 0 && (
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {extra.slice(0, 8).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
      </span>
    </div>
  );
}

type Tone = 'info' | 'ok' | 'warn' | 'err';

const TONES: Record<Tone, { bg: string; border: string; fg: string; icon: IconName }> = {
  info: { bg: tokens.accentHi, border: 'transparent', fg: tokens.accentDim, icon: 'info' },
  ok: { bg: '#defbe6', border: 'transparent', fg: '#0e6027', icon: 'check' },
  warn: { bg: '#fcf4d6', border: 'transparent', fg: '#684e00', icon: 'warning' },
  err: { bg: '#fff1f1', border: 'transparent', fg: '#a2191f', icon: 'warning' },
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
