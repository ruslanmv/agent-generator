// Page structure: header, panels, tabs, key/value rows, status pills, copy button.

import { useState, type CSSProperties, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import type { RunStatus } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Pill, type PillVariant } from '@/components/primitives/Pill';
import { RUN_STATUS_LABEL } from '@/lib/format';
import { tokens } from '@/styles/tokens';

export function Page({ children, width = 1080 }: { children: ReactNode; width?: number }) {
  return (
    <div className="ag-page" style={{ maxWidth: width }}>
      {children}
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
  eyebrow,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
}) {
  return (
    <div className="ag-page-header">
      <div style={{ flex: 1, minWidth: 0 }}>
        {eyebrow && <div className="ag-eyebrow" style={{ marginBottom: 6 }}>{eyebrow}</div>}
        <h1 className="ag-h2" style={{ margin: 0 }}>{title}</h1>
        {subtitle && (
          <div className="ag-body" style={{ marginTop: 6, color: tokens.ink3 }}>
            {subtitle}
          </div>
        )}
      </div>
      {actions && <div className="ag-row" style={{ flexWrap: 'wrap' }}>{actions}</div>}
    </div>
  );
}

export function Panel({
  title,
  actions,
  children,
  padded = true,
  style,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  padded?: boolean;
  style?: CSSProperties;
}) {
  return (
    <section style={{ border: `1px solid ${tokens.border}`, background: '#fff', ...style }}>
      {(title || actions) && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            padding: '12px 16px',
            borderBottom: `1px solid ${tokens.border}`,
          }}
        >
          <div className="ag-h4" style={{ flex: 1 }}>{title}</div>
          {actions}
        </div>
      )}
      <div style={{ padding: padded ? 16 : 0 }}>{children}</div>
    </section>
  );
}

export interface TabItem {
  to: string;
  label: string;
  end?: boolean;
  badge?: ReactNode;
}

/** Route-based tabs: each tab is a link, so tabs are bookmarkable and work with Back. */
export function RouteTabs({ items }: { items: TabItem[] }) {
  return (
    <nav className="ag-tabs" aria-label="Sections">
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end}
          className={({ isActive }) => (isActive ? 'ag-tab ag-tab-on' : 'ag-tab')}
        >
          {item.label}
          {item.badge}
        </NavLink>
      ))}
    </nav>
  );
}

/** State-based tabs for sub-sections inside a page. */
export function Tabs<T extends string>({
  value,
  onChange,
  items,
}: {
  value: T;
  onChange: (value: T) => void;
  items: { id: T; label: string }[];
}) {
  return (
    <div className="ag-tabs" role="tablist">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={value === item.id}
          className={value === item.id ? 'ag-tab ag-tab-on' : 'ag-tab'}
          onClick={() => onChange(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

export function KeyValue({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'minmax(96px, max-content) minmax(0, 1fr)', rowGap: 8, columnGap: 16 }}>
      {rows.map(([key, value], i) => (
        <div key={i} style={{ display: 'contents' }}>
          <dt className="ag-small" style={{ color: tokens.muted }}>{key}</dt>
          <dd style={{ margin: 0, fontSize: 13, color: tokens.ink2, minWidth: 0, overflowWrap: 'anywhere' }}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const STATUS_VARIANT: Record<string, PillVariant> = {
  pending: 'default',
  queued: 'default',
  preparing: 'accent',
  running: 'accent',
  waiting_for_approval: 'warn',
  succeeded: 'ok',
  failed: 'err',
  cancelled: 'default',
  timed_out: 'err',
};

export function RunStatusPill({ status }: { status: RunStatus | string }) {
  const live = status === 'running' || status === 'preparing' || status === 'queued';
  return (
    <Pill variant={STATUS_VARIANT[status] ?? 'default'}>
      {live && <span className="ag-pulse" style={{ width: 6, height: 6, borderRadius: '50%', background: 'currentColor' }} />}
      {RUN_STATUS_LABEL[status] ?? status}
    </Pill>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* clipboard unavailable — the text is still selectable */
        }
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        background: 'none',
        border: `1px solid ${tokens.border}`,
        padding: '4px 8px',
        cursor: 'pointer',
        fontSize: 12,
        color: tokens.ink2,
      }}
    >
      <Icon name={copied ? 'check' : 'copy'} size={12} />
      {copied ? 'Copied' : label}
    </button>
  );
}

export function CodeBlock({ children, maxHeight = 360 }: { children: string; maxHeight?: number }) {
  return (
    <pre
      className="ag-mono"
      style={{
        margin: 0,
        background: tokens.termBg,
        color: tokens.termInk,
        padding: 14,
        fontSize: 12,
        lineHeight: 1.55,
        overflow: 'auto',
        maxHeight,
        whiteSpace: 'pre',
      }}
    >
      {children}
    </pre>
  );
}
