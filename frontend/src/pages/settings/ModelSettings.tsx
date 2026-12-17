// Model connections: the operator's managed models, the user's own API keys, local
// servers and OllaBridge pairings. Each can be tested; results show what works.

import { useState } from 'react';
import { ollabridge, providers } from '@/api/endpoints';
import type { Connection, Diagnostics } from '@/api/types';
import { connectionLabel } from '@/lib/format';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { ConfirmDialog, Dialog } from '@/components/ui/Dialog';
import { EmptyState, ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { Field } from '@/components/ui/forms';
import { Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { timeAgo } from '@/lib/format';
import { useAction, useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';

type Kind = 'api_key' | 'local';

const PRESETS: { label: string; kind: Kind; base_url: string; model: string }[] = [
  { label: 'OpenAI', kind: 'api_key', base_url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { label: 'Ollama on this computer', kind: 'local', base_url: 'http://127.0.0.1:11434/v1', model: '' },
  { label: 'Other OpenAI-compatible', kind: 'api_key', base_url: '', model: '' },
];

export function ModelSettings() {
  const list = useAsync(() => providers.list(), []);
  const [editing, setEditing] = useState<Connection | 'new' | null>(null);
  const [toDelete, setToDelete] = useState<Connection | null>(null);
  const toast = useToast();

  if (list.loading) return <Loading />;
  if (list.error || !list.data) return <ErrorState error={list.error} onRetry={list.reload} />;
  const { connections, local_allowed, ollabridge_available } = list.data;
  const own = connections.filter((c) => c.kind !== 'ollabridge');

  return (
    <div className="ag-stack" style={{ gap: 24, maxWidth: 860 }}>
      {ollabridge_available && <OllaBridgePanel onChange={list.reload} />}
      <Panel
        title="Other model connections"
        actions={
          <Button size="sm" variant="primary" onClick={() => setEditing('new')}>
            <Icon name="plus" size={12} /> Add connection
          </Button>
        }
        padded={false}
      >
        <div className="ag-small" style={{ padding: '12px 16px 0' }}>
          Any OpenAI-compatible endpoint works. Keys are encrypted on the server and never sent back. An agent always uses the model you chose; if it fails, you see the error — the app never switches models.
        </div>
        {own.length === 0 ? (
          <div style={{ padding: 16 }}>
            <EmptyState icon="llm" title="No model connection yet">
              OllaBridge is the preferred provider. You can also add another compatible endpoint here.
            </EmptyState>
          </div>
        ) : (
          <div style={{ marginTop: 8 }}>
            {own.map((c) => (
              <ConnectionRow key={c.id} connection={c} onEdit={() => setEditing(c)} onDelete={() => setToDelete(c)} onTested={list.reload} />
            ))}
          </div>
        )}
      </Panel>

      {editing && (
        <ConnectionDialog
          connection={editing === 'new' ? null : editing}
          localAllowed={local_allowed}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            list.reload();
          }}
        />
      )}
      {toDelete && (
        <ConfirmDialog
          title={`Delete ${toDelete.name}?`}
          confirmLabel="Delete"
          danger
          onClose={() => setToDelete(null)}
          onConfirm={async () => {
            await providers.remove(toDelete.id);
            toast('Connection deleted');
            list.reload();
          }}
        >
          The saved key is deleted. Agents that use this connection stop working until you choose another model.
        </ConfirmDialog>
      )}
    </div>
  );
}

function ConnectionRow({ connection: c, onEdit, onDelete, onTested }: { connection: Connection; onEdit: () => void; onDelete: () => void; onTested: () => void }) {
  const [result, setResult] = useState<Diagnostics | null>(c.last_test);
  const test = useAction(async () => {
    setResult(await providers.test({ connection_id: c.id, model: c.default_model ?? undefined }));
    onTested();
  });
  return (
    <div className="ag-list-row" style={{ padding: '12px 16px' }}>
      <div className="ag-row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div style={{ flex: 1, minWidth: 200 }}>
          <div style={{ fontSize: 14, fontWeight: 500 }}>{connectionLabel(c)}</div>
          <div className="ag-small ag-mono" style={{ marginTop: 2, overflowWrap: 'anywhere' }}>
            {c.kind === 'managed' ? 'Provided by this server' : c.base_url}
            {c.default_model && ` · ${c.default_model}`}
          </div>
        </div>
        {result && <Pill variant={result.ok ? 'ok' : 'err'}>{result.ok ? 'working' : 'problem'}</Pill>}
        <Button size="sm" variant="ghost" onClick={() => void test.run()} disabled={test.busy}>
          {test.busy ? 'Testing…' : 'Test'}
        </Button>
        {c.editable && (
          <>
            <Button size="sm" variant="ghost" iconOnly aria-label={`Edit ${c.name}`} onClick={onEdit}>
              <Icon name="edit" size={12} />
            </Button>
            <Button size="sm" variant="ghost" iconOnly aria-label={`Delete ${c.name}`} onClick={onDelete}>
              <Icon name="trash" size={12} />
            </Button>
          </>
        )}
      </div>
      <InlineError error={test.error} />
      {result && <DiagnosticsView result={result} />}
    </div>
  );
}

const CHECK_TONE = { pass: tokens.ok, warn: tokens.warn, fail: tokens.err, skipped: tokens.muted } as const;
const CHECK_ICON = { pass: 'check', warn: 'warning', fail: 'x', skipped: 'dot' } as const;

function DiagnosticsView({ result }: { result: Diagnostics }) {
  return (
    <div style={{ marginTop: 10, background: tokens.surface, padding: '10px 12px' }}>
      <div className="ag-small" style={{ marginBottom: 6 }}>
        Tested {timeAgo(result.tested_at)}{result.model ? ` with ${result.model}` : ''}
      </div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {result.checks.map((check) => (
          <li key={check.id} style={{ display: 'flex', gap: 8, fontSize: 13 }}>
            <Icon name={CHECK_ICON[check.status]} size={13} stroke={CHECK_TONE[check.status]} style={{ marginTop: 3, flexShrink: 0 }} />
            <span>
              <b style={{ fontWeight: 500 }}>{check.label}</b>
              <span style={{ color: tokens.ink3 }}> — {check.detail}</span>
              {check.latency_ms != null && <span className="ag-small"> · {check.latency_ms} ms</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ConnectionDialog({
  connection,
  localAllowed,
  onClose,
  onSaved,
}: {
  connection: Connection | null;
  localAllowed: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [kind, setKind] = useState<Kind>(connection?.kind === 'local' ? 'local' : 'api_key');
  const [name, setName] = useState(connection?.name ?? '');
  const [baseUrl, setBaseUrl] = useState(connection?.base_url ?? '');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState(connection?.default_model ?? '');
  const [result, setResult] = useState<Diagnostics | null>(null);

  const test = useAction(async () => {
    setResult(
      await providers.test(
        connection && !apiKey && baseUrl === connection.base_url
          ? { connection_id: connection.id, model: model || undefined }
          : { base_url: baseUrl, api_key: apiKey || undefined, model: model || undefined },
      ),
    );
  });
  const save = useAction(async () => {
    if (connection) {
      await providers.update(connection.id, {
        name: name !== connection.name ? name : null,
        base_url: baseUrl !== connection.base_url ? baseUrl : null,
        api_key: apiKey || null,
        default_model: model !== (connection.default_model ?? '') ? model : null,
      });
    } else {
      await providers.create({ name, kind, base_url: baseUrl, api_key: apiKey || null, default_model: model || null });
    }
    toast('Connection saved');
    onSaved();
  });

  const presets = PRESETS.filter((p) => p.kind !== 'local' || localAllowed);
  const valid = name.trim() && baseUrl.trim().length >= 8 && (connection || kind === 'local' || apiKey);

  return (
    <Dialog
      title={connection ? `Edit ${connection.name}` : 'Add a model connection'}
      onClose={onClose}
      width={620}
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={() => void test.run()} disabled={!baseUrl || test.busy}>
            {test.busy ? 'Testing…' : 'Test'}
          </Button>
          <Button size="sm" variant="primary" onClick={() => void save.run()} disabled={!valid || save.busy}>
            {save.busy ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <div className="ag-stack">
        {!connection && (
          <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
            {presets.map((p) => (
              <Button
                key={p.label}
                size="sm"
                variant="ghost"
                onClick={() => {
                  setKind(p.kind);
                  setBaseUrl(p.base_url);
                  setModel(p.model);
                  if (!name) setName(p.label === 'Other OpenAI-compatible' ? '' : p.label);
                }}
              >
                {p.label}
              </Button>
            ))}
          </div>
        )}
        <Field label="Name" htmlFor="c-name">
          <Input id="c-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. OpenAI" />
        </Field>
        {!connection && localAllowed && (
          <label className="ag-row" style={{ fontSize: 13, cursor: 'pointer' }}>
            <input type="checkbox" checked={kind === 'local'} onChange={(e) => setKind(e.target.checked ? 'local' : 'api_key')} />
            This is a model server on this computer or my network (no key needed)
          </label>
        )}
        <Field label="Endpoint URL" htmlFor="c-url" hint="The OpenAI-compatible base URL, usually ending in /v1.">
          <Input id="c-url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://…/v1" className="ag-mono" />
        </Field>
        <Field label={kind === 'local' ? 'API key (optional)' : 'API key'} htmlFor="c-key" hint={connection?.has_key ? 'Leave empty to keep the saved key.' : undefined}>
          <Input id="c-key" type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={connection?.has_key ? '••••••••' : ''} />
        </Field>
        <Field label="Default model" htmlFor="c-model" hint="Agents can choose another model from this connection.">
          <Input id="c-model" value={model} onChange={(e) => setModel(e.target.value)} placeholder="e.g. gpt-4o-mini or qwen2.5:3b" className="ag-mono" />
        </Field>
        {result && (
          <>
            <DiagnosticsView result={result} />
            {result.models.length > 0 && (
              <div className="ag-small">
                Models offered:{' '}
                {result.models.slice(0, 12).map((m, i) => (
                  <span key={m}>
                    {i > 0 && ', '}
                    <button type="button" onClick={() => setModel(m)} style={{ border: 'none', background: 'none', padding: 0, color: tokens.accent, cursor: 'pointer', font: 'inherit' }}>
                      {m}
                    </button>
                  </span>
                ))}
                {result.models.length > 12 && ` and ${result.models.length - 12} more`}
              </div>
            )}
          </>
        )}
        <InlineError error={test.error ?? save.error} />
      </div>
    </Dialog>
  );
}

function OllaBridgePanel({ onChange }: { onChange: () => void }) {
  const status = useAsync(() => ollabridge.status(), []);
  const toast = useToast();
  const [code, setCode] = useState('');
  const [serverUrl, setServerUrl] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [toUnpair, setToUnpair] = useState<Connection | null>(null);
  const [diagnostics, setDiagnostics] = useState<{ id: string; report: Diagnostics } | null>(null);
  const testPair = useAction(async (id: string) => { setDiagnostics(null); setDiagnostics({ id, report: await providers.test({ connection_id: id }) }); });
  const pair = useAction(async () => {
    const result = await ollabridge.pair(code.trim().replace(/-/g, ''), serverUrl.trim() || undefined);
    toast(`Paired with ${result.server_url}`);
    setCode('');
    status.reload();
    onChange();
  });

  return (
    <Panel title="OllaBridge · Preferred provider">
      <div className="ag-small" style={{ marginBottom: 12 }}>
        Connect your OllaBridge Cloud account using Device Pairing. Open{' '}
        <a href="https://app.ollabridge.com/" target="_blank" rel="noopener noreferrer" style={{ color: tokens.accent }}>OllaBridge Cloud ↗</a>, create a fresh pairing code and paste it here. No API key needs to be entered.
      </div>
      {status.loading && <Loading padded={false} />}
      {status.error && <ErrorState error={status.error} onRetry={status.reload} />}
      {status.data && (
        <div className="ag-stack">
          {status.data.connections.map((c) => (
            <div key={c.id} className="ag-row" style={{ border: `1px solid ${tokens.border}`, padding: '10px 12px', flexWrap: 'wrap' }}>
              <span style={{ flex: 1, fontSize: 13 }}>
                <b style={{ fontWeight: 500 }}>{c.name}</b> <span className="ag-mono ag-small">{c.base_url}</span>
              </span>
              <Pill variant="ok">paired</Pill>
              <Button size="sm" variant="ghost" onClick={() => void testPair.run(c.id)} disabled={testPair.busy}>Test connection</Button>
              <Button size="sm" variant="ghost" onClick={() => setToUnpair(c)}>Unpair</Button>
            </div>
          ))}
          <div className="ag-small">Base URL: <span className="ag-mono">{serverUrl || status.data.default_server_url || "Not configured"}</span></div>
          <InlineError error={testPair.error} />
          {diagnostics && <div><div className="ag-small">Test result for {status.data.connections.find((c) => c.id === diagnostics.id)?.name ?? 'selected pairing'}</div><DiagnosticsView result={diagnostics.report} /></div>}
          <form
            className="ag-stack"
            style={{ gap: 8 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (code.trim()) void pair.run();
            }}
          >
            <div className="ag-row" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 200 }}>
                <Field label="Device pairing code" htmlFor="ob-code" hint="Use the current code from your OllaBridge Cloud dashboard.">
                  <Input id="ob-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="ABCD-1234" className="ag-mono" autoComplete="off" />
                </Field>
              </div>
              <Button type="submit" size="sm" variant="primary" disabled={!code.trim() || pair.busy} style={{ height: 36 }}>
                {pair.busy ? 'Pairing…' : 'Pair'}
              </Button>
            </div>
            {advanced ? (
              <Field label="OllaBridge server" htmlFor="ob-url" hint={status.data.default_server_url ? `Default: ${status.data.default_server_url}` : 'Required: this server has no default OllaBridge address.'}>
                <Input id="ob-url" value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} placeholder="https://…" className="ag-mono" />
              </Field>
            ) : (
              <button type="button" onClick={() => setAdvanced(true)} style={{ border: 'none', background: 'none', padding: 0, color: tokens.accent, cursor: 'pointer', fontSize: 12, alignSelf: 'flex-start' }}>
                Use a different OllaBridge server
              </button>
            )}
            <InlineError error={pair.error} />
          </form>
          {!status.data.default_server_url && !advanced && (
            <Notice tone="warn">This server has no default OllaBridge address. Enter the server address to pair.</Notice>
          )}
        </div>
      )}
      {toUnpair && (
        <ConfirmDialog
          title="Unpair OllaBridge?"
          confirmLabel="Unpair"
          danger
          onClose={() => setToUnpair(null)}
          onConfirm={async () => {
            await ollabridge.unpair(toUnpair.id);
            setDiagnostics(null);
            toast('Unpaired');
            status.reload();
            onChange();
          }}
        >
          Agents using this pairing stop working until you pair again or choose another model.
        </ConfirmDialog>
      )}
    </Panel>
  );
}
