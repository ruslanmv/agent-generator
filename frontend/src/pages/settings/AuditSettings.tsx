// Audit log (administrators): every change made through the API, as the server records it
// — method, path, status, account, IP address and request id, never request bodies. The
// log is always on. Filters and paging run on the server; exports contain exactly the
// records loaded on screen, as the API returned them.

import { useCallback, useEffect, useState } from 'react';
import { audit, type AuditFilters, type AuditRecord, type AuditStatusClass } from '@/api/settings';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { EmptyState, ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { Field, Select } from '@/components/ui/forms';
import { Panel } from '@/components/ui/layout';
import { toCsv } from '@/lib/csv';
import { fs } from '@/lib/platform';
import { useSession } from '@/lib/session';
import { tokens } from '@/styles/tokens';

const PAGE = 100;
const COLUMNS: (keyof AuditRecord & string)[] = ['created_at', 'actor_username', 'actor_id', 'method', 'path', 'status_code', 'ip', 'request_id', 'id'];

export function AuditSettings() {
  const { user } = useSession();
  if (user?.role !== 'admin') {
    return <Notice tone="warn">Only administrators can read the audit log.</Notice>;
  }
  return <AuditLog />;
}

function AuditLog() {
  const [form, setForm] = useState<AuditFilters>({});
  const [filters, setFilters] = useState<AuditFilters>({});
  const [rows, setRows] = useState<AuditRecord[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [exportError, setExportError] = useState<Error | null>(null);

  const load = useCallback(async (applied: AuditFilters, after?: AuditRecord) => {
    setBusy(true);
    setError(null);
    try {
      const page = await audit.list({ ...applied, limit: PAGE, afterId: after?.id });
      setRows((current) => (after && current ? [...current, ...page] : page));
      setMore(page.length === PAGE);
    } catch (err) {
      setError(err as Error);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load(filters);
  }, [filters, load]);

  const save = async (kind: 'json' | 'csv') => {
    if (!rows) return;
    setExportError(null);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const content = kind === 'json' ? JSON.stringify(rows, null, 2) : toCsv(rows, COLUMNS);
    try {
      await fs.saveFile(`audit-${stamp}.${kind}`, new TextEncoder().encode(content), kind === 'json' ? 'application/json' : 'text/csv');
    } catch (err) {
      setExportError(err as Error);
    }
  };

  return (
    <div className="ag-stack" style={{ gap: 20 }}>
      <Notice>
        The audit log is always on and cannot be switched off. It records every change made through the API — never request bodies — and is
        kept until an administrator removes it from the database. When an account is deleted, its records stay without the name and IP address.
      </Notice>

      <Panel title="Filter">
        <form
          className="ag-audit-filters"
          onSubmit={(e) => {
            e.preventDefault();
            setFilters({ ...form, actor: form.actor?.trim(), path: form.path?.trim() });
          }}
        >
          <Field label="Account" htmlFor="au-actor">
            <Input id="au-actor" value={form.actor ?? ''} placeholder="Name or id" onChange={(e) => setForm((f) => ({ ...f, actor: e.target.value }))} />
          </Field>
          <Field label="Path contains" htmlFor="au-path">
            <Input id="au-path" value={form.path ?? ''} placeholder="/agents" className="ag-mono" onChange={(e) => setForm((f) => ({ ...f, path: e.target.value }))} />
          </Field>
          <Field label="Method" htmlFor="au-method">
            <Select id="au-method" value={form.method ?? ''} onChange={(e) => setForm((f) => ({ ...f, method: e.target.value }))}>
              <option value="">Any</option>
              {['POST', 'PUT', 'PATCH', 'DELETE'].map((m) => <option key={m} value={m}>{m}</option>)}
            </Select>
          </Field>
          <Field label="Result" htmlFor="au-status">
            <Select id="au-status" value={form.status ?? ''} onChange={(e) => setForm((f) => ({ ...f, status: (e.target.value || undefined) as AuditStatusClass | undefined }))}>
              <option value="">Any</option>
              <option value="2xx">Succeeded (2xx)</option>
              <option value="3xx">Redirected (3xx)</option>
              <option value="4xx">Refused (4xx)</option>
              <option value="5xx">Server error (5xx)</option>
            </Select>
          </Field>
          <div className="ag-row" style={{ alignSelf: 'end', gap: 8 }}>
            <Button type="submit" variant="primary" size="sm" disabled={busy}>Apply</Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setForm({});
                setFilters({});
              }}
            >
              Reset
            </Button>
          </div>
        </form>
      </Panel>

      <Panel
        title="Records"
        padded={false}
        actions={
          <div className="ag-row" style={{ gap: 6 }}>
            <Button size="sm" variant="ghost" onClick={() => void save('json')} disabled={!rows?.length}>
              <Icon name="download" size={12} /> JSON
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void save('csv')} disabled={!rows?.length}>
              <Icon name="download" size={12} /> CSV
            </Button>
          </div>
        }
      >
        {rows === null && busy && <Loading />}
        {rows === null && error && <div style={{ padding: 16 }}><ErrorState error={error} onRetry={() => void load(filters)} /></div>}
        {rows?.length === 0 && <div style={{ padding: 16 }}><EmptyState icon="shield" title="No matching records" /></div>}
        {rows && rows.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table className="ag-table">
              <thead>
                <tr>
                  <th scope="col">Time (UTC)</th>
                  <th scope="col">Account</th>
                  <th scope="col">Request</th>
                  <th scope="col">Result</th>
                  <th scope="col">IP</th>
                  <th scope="col">Request id</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="ag-num" style={{ whiteSpace: 'nowrap' }}>{r.created_at.replace('T', ' ').replace('Z', '')}</td>
                    <td>{r.actor_username ?? (r.actor_id ? <span className="ag-mono ag-small">{r.actor_id}</span> : <span className="ag-small">no account</span>)}</td>
                    <td className="ag-mono" style={{ fontSize: 12, overflowWrap: 'anywhere', minWidth: 220 }}>{r.method} {r.path}</td>
                    <td className="ag-num" style={{ color: r.status_code >= 500 ? tokens.err : r.status_code >= 400 ? tokens.warn : tokens.ink2 }}>{r.status_code}</td>
                    <td className="ag-mono ag-small">{r.ip ?? '—'}</td>
                    <td className="ag-mono ag-small" style={{ whiteSpace: 'nowrap' }}>{r.request_id ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {rows && (
          <div className="ag-row" style={{ padding: '10px 16px', flexWrap: 'wrap', gap: 10 }}>
            <span className="ag-small" aria-live="polite">{rows.length} record{rows.length === 1 ? '' : 's'} loaded</span>
            {more && (
              <Button size="sm" variant="ghost" onClick={() => void load(filters, rows[rows.length - 1])} disabled={busy}>
                {busy ? 'Loading…' : 'Load more'}
              </Button>
            )}
          </div>
        )}
        {rows && error && <div style={{ padding: '0 16px 12px' }}><InlineError error={error} /></div>}
        <div style={{ padding: exportError ? '0 16px 12px' : 0 }}><InlineError error={exportError} /></div>
      </Panel>
    </div>
  );
}
