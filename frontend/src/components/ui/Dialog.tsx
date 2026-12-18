// Modal dialog and confirmation. Escape and the backdrop close it; focus moves into the
// dialog when it opens and returns to the previous element when it closes.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { tokens } from '@/styles/tokens';
import { InlineError } from './feedback';

export function Dialog({
  title,
  onClose,
  children,
  footer,
  width = 520,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = panel.current?.querySelector<HTMLElement>(
      'input, textarea, select, button:not([aria-label="Close"]), [href]',
    );
    (first ?? panel.current)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus?.();
    };
  }, []);

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'var(--ag-backdrop)',
        zIndex: 80,
        animation: 'ag-fade 120ms ease-out',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        style={{
          background: tokens.panel,
          color: tokens.ink,
          width: '100%',
          maxWidth: width,
          maxHeight: 'calc(100dvh - 32px)',
          display: 'flex',
          flexDirection: 'column',
          border: `1px solid ${tokens.border}`,
          borderRadius: tokens.radiusXl,
          boxShadow: tokens.shadowLg,
          outline: 'none',
          overflow: 'hidden',
          animation: 'ag-pop 150ms ease-out',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            padding: '16px 20px',
            borderBottom: `1px solid ${tokens.border}`,
          }}
        >
          <div className="ag-h4" style={{ flex: 1, fontSize: 15 }}>
            {title}
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="ag-iconbtn"
            style={{ width: 30, height: 30 }}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
        <div style={{ padding: 20, overflow: 'auto', flex: 1 }}>{children}</div>
        {footer && (
          <div
            style={{
              padding: '12px 20px',
              borderTop: `1px solid ${tokens.border}`,
              background: tokens.surface,
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Ask before something that cannot be undone. With `typeToConfirm`, the user must type
 * that word first (used for deleting an account).
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  danger = false,
  typeToConfirm,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  typeToConfirm?: string;
  onConfirm: () => Promise<unknown> | void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [typed, setTyped] = useState('');
  const ready = !typeToConfirm || typed.trim() === typeToConfirm;

  const confirm = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={title}
      onClose={busy ? () => {} : onClose}
      width={460}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} size="sm" onClick={confirm} disabled={busy || !ready}>
            {busy ? 'Working…' : confirmLabel}
          </Button>
        </>
      }
    >
      <div className="ag-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div>{children}</div>
        {typeToConfirm && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span className="ag-small">
              Type <b className="ag-mono">{typeToConfirm}</b> to confirm.
            </span>
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Confirmation" />
          </label>
        )}
        <InlineError error={error} />
      </div>
    </Dialog>
  );
}
