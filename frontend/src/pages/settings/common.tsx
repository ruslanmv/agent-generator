// Building blocks shared by the settings pages.

import type { ReactNode } from 'react';
import { ErrorState, Loading, Notice } from '@/components/ui/feedback';
import type { AccountPreferences } from '@/lib/new-agent-defaults';
import { usePreferences } from '@/lib/preferences';
import { tokens } from '@/styles/tokens';

/** Label (and hint) on the left, the control on the right; stacked on phones. */
export function SettingRow({ label, hint, htmlFor, children }: { label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode }) {
  const title = <span style={{ fontSize: 13, fontWeight: 500, color: tokens.ink2 }}>{label}</span>;
  return (
    <div className="ag-setting-row">
      <div style={{ paddingTop: 6 }}>
        {htmlFor ? <label htmlFor={htmlFor}>{title}</label> : title}
        {hint && <div className="ag-small" style={{ marginTop: 2 }}>{hint}</div>}
      </div>
      <div style={{ minWidth: 0 }}>{children}</div>
    </div>
  );
}

/** Render account preferences once loaded, with real loading and error states. */
export function PreferencesGate({ children }: { children: (preferences: AccountPreferences) => ReactNode }) {
  const { status, preferences, error, reload, notices } = usePreferences();
  if (status === 'loading') return <Loading label="Loading your preferences…" padded={false} />;
  if (status === 'error' || !preferences) return <ErrorState error={error} onRetry={reload} title="Couldn't load your preferences" />;
  return (
    <>
      {notices.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <Notice tone="warn">{notices.join(' ')}</Notice>
        </div>
      )}
      {children(preferences)}
    </>
  );
}
