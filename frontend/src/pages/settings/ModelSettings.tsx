// Model providers. OllaBridge comes first: a gateway on this computer (where the server may
// reach local addresses) or OllaBridge Cloud (Device Pairing: the code is exchanged on the
// server for a token that is stored encrypted). Then every other model connection: the
// operator's managed models, the user's own API keys and local servers. Each can be tested;
// results show what works. A connection can be the default for new agents — existing
// agents never change model.

import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiUrl, SESSION_IN_COOKIES } from '@/api/client';
import { ollabridge, providers } from '@/api/endpoints';
import type { Connection, Diagnostics, LocalGateway } from '@/api/types';
import { connectionLabel } from '@/lib/format';
import {
  namesLocalhost,
  normalizePairingCode,
  OLLABRIDGE_CLOUD_URL,
  pairingCodeProblem,
  pairingState,
  withLoopbackAddress,
  type PairingState,
} from '@/lib/pairing';
import { usePreferences } from '@/lib/preferences';
import { useSavePreferences } from './useSavePreferences';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { ConfirmDialog, Dialog } from '@/components/ui/Dialog';
import { EmptyState, ErrorState, InlineError, Loading } from '@/components/ui/feedback';
import { Field, Segmented } from '@/components/ui/forms';
import { Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { timeAgo } from '@/lib/format';
import { useAction, useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';

type Kind = 'api_key' | 'local';

type Preset = { label: string; kind: Kind; base_url: string; model: string };

/** What the server says about Hugging Face Inference Providers. */
type HuggingFaceInfo = { routerUrl: string; recommended: string[] };

function presetsFor(hf: HuggingFaceInfo): Preset[] {
  return [
    { label: 'OpenAI', kind: 'api_key', base_url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    { label: 'Hugging Face', kind: 'api_key', base_url: hf.routerUrl, model: hf.recommended[0] ?? '' },
    { label: 'Ollama on this computer', kind: 'local', base_url: 'http://127.0.0.1:11434/v1', model: '' },
    { label: 'Other OpenAI-compatible', kind: 'api_key', base_url: '', model: '' },
  ];
}

const HF_PRICING = 'https://huggingface.co/docs/inference-providers/pricing';
const HF_TOKENS = 'https://huggingface.co/settings/tokens';
// Consent starts with a top-level visit to this API page, which needs the signed-in user
// from the session cookie: see SESSION_IN_COOKIES.
const HF_CONNECT = apiUrl('/api/v1/auth/huggingface/models/connect');

const sameUrl = (a: string, b: string) => a.trim().replace(/\/+$/, '') === b.trim().replace(/\/+$/, '');

/** Back from "Connect Hugging Face models": what happened, in words. */
const HF_OUTCOME: Record<string, { tone: 'ok' | 'warn' | 'err'; text: string }> = {
  connected: { tone: 'ok', text: 'Hugging Face models are connected. Choose one when you create an agent, or in an agent’s settings.' },
  cancelled: { tone: 'warn', text: 'You cancelled on Hugging Face. Nothing was connected.' },
  expired: { tone: 'warn', text: 'That attempt expired, or a different account is signed in now. Try again.' },
  scope: { tone: 'err', text: 'Hugging Face did not grant permission to make inference calls, so nothing was connected.' },
  limit: { tone: 'err', text: 'You already keep the most connections allowed. Delete one, then try again.' },
  failed: { tone: 'err', text: 'Hugging Face did not complete the connection. Try again in a moment.' },
  unavailable: { tone: 'err', text: 'Hugging Face models are not offered on this server.' },
};

export function ModelSettings() {
  const list = useAsync(() => providers.list(), []);
  const [editing, setEditing] = useState<Connection | 'new' | null>(null);
  const [toDelete, setToDelete] = useState<Connection | null>(null);
  const toast = useToast();

  if (list.loading) return <Loading />;
  if (list.error || !list.data) return <ErrorState error={list.error} onRetry={list.reload} />;
  const { connections, local_allowed } = list.data;
  const own = connections.filter((c) => c.kind !== 'ollabridge');
  const hf: HuggingFaceInfo = { routerUrl: list.data.huggingface_router_url, recommended: list.data.huggingface_recommended ?? [] };
  const hfConnection = connections.find((c) => c.kind === 'huggingface') ?? null;

  return (
    <div className="ag-stack" style={{ gap: 24, maxWidth: 860 }}>
      <OllaBridgePanel onChange={list.reload} localAllowed={local_allowed} />
      {list.data.huggingface_models_available && <HuggingFacePanel hf={hf} connection={hfConnection} onDelete={setToDelete} />}
      <Panel
        title="Model connections"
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
        <DefaultNote />
        {own.length === 0 ? (
          <div style={{ padding: 16 }}>
            {connections.length === 0 ? (
              <EmptyState
                icon="llm"
                title="Connect an AI model to get started."
                action={
                  <Button size="sm" variant="primary" onClick={() => setEditing('new')}>
                    <Icon name="llm" size={12} /> Configure model
                  </Button>
                }
              >
                Pair OllaBridge above (the preferred provider), or add any OpenAI-compatible endpoint, such as Ollama on this computer.
              </EmptyState>
            ) : (
              <EmptyState icon="llm" title="No other model connection">
                OllaBridge is connected. You can also add another compatible endpoint here.
              </EmptyState>
            )}
          </div>
        ) : (
          <div style={{ marginTop: 8 }}>
            {own.map((c) => (
              <ConnectionRow
                key={c.id}
                connection={c}
                canReconnect={list.data!.huggingface_models_available && SESSION_IN_COOKIES}
                onEdit={() => setEditing(c)}
                onDelete={() => setToDelete(c)}
                onTested={list.reload}
              />
            ))}
          </div>
        )}
      </Panel>

      {editing && (
        <ConnectionDialog
          connection={editing === 'new' ? null : editing}
          localAllowed={local_allowed}
          hf={hf}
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
          {toDelete.kind === 'huggingface'
            ? 'The saved Hugging Face access is deleted from this server. Agents that use it stop working until you choose another model.'
            : 'The saved key is deleted. Agents that use this connection stop working until you choose another model.'}
        </ConfirmDialog>
      )}
    </div>
  );
}

/** Which connection new agents start with (Settings → Defaults), in one line. */
function DefaultNote() {
  const { status, preferences } = usePreferences();
  if (status !== 'ready' || !preferences) return null;
  return (
    <div className="ag-small" style={{ padding: '6px 16px 0' }}>
      {preferences.new_agent.connection_id ? 'The connection marked “default for new agents” is pre-selected when you create an agent.' : 'No default for new agents: you choose a connection for each agent.'}{' '}
      <Link to="/settings/defaults" className="ag-link">Defaults</Link>
    </div>
  );
}

/** “Default for new agents” badge, or a button to make this connection the default. */
function DefaultControl({ connection: c }: { connection: Connection }) {
  const { status, preferences } = usePreferences();
  const { update, saving, error } = useSavePreferences();
  const toast = useToast();
  if (status !== 'ready' || !preferences) return null;
  if (preferences.new_agent.connection_id === c.id) return <Pill variant="accent">default for new agents</Pill>;
  return (
    <>
      <Button
        size="sm"
        variant="quiet"
        disabled={saving}
        title={error ? error.message : undefined}
        onClick={async () => {
          const ok = await update((p) => ({ ...p, new_agent: { ...p.new_agent, connection_id: c.id, model: c.default_model ?? null } }));
          if (ok) toast(`${c.name} is now the default for new agents`);
        }}
      >
        Use for new agents
      </Button>
      {error && <span className="ag-small" role="alert" style={{ color: tokens.err }}>{error.message}</span>}
    </>
  );
}

function ConnectionRow({
  connection: c,
  canReconnect,
  onEdit,
  onDelete,
  onTested,
}: {
  connection: Connection;
  canReconnect: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onTested: () => void;
}) {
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
        <DefaultControl connection={c} />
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
        {c.kind === 'huggingface' && (
          <>
            {canReconnect && (
              <a className="ag-btn ag-btn-ghost ag-btn-sm" href={HF_CONNECT}>
                Reconnect
              </a>
            )}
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
  hf,
  onClose,
  onSaved,
}: {
  connection: Connection | null;
  localAllowed: boolean;
  hf: HuggingFaceInfo;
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

  const presets = presetsFor(hf).filter((p) => p.kind !== 'local' || localAllowed);
  const isRouter = Boolean(baseUrl) && sameUrl(baseUrl, hf.routerUrl);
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
        {isRouter && (
          <div className="ag-small" role="note">
            Use a Hugging Face access token with the “Make calls to Inference Providers” permission (
            <a className="ag-link" href={HF_TOKENS} target="_blank" rel="noreferrer">
              create one on Hugging Face<span className="ag-sr-only"> (opens in a new tab)</span>
            </a>
            ). Requests are billed to that Hugging Face account; they are not free.{' '}
            <a className="ag-link" href={HF_PRICING} target="_blank" rel="noreferrer">
              Pricing<span className="ag-sr-only"> (opens in a new tab)</span>
            </a>
          </div>
        )}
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

const STATE_PILL: Record<PairingState, { variant: 'ok' | 'default' | 'warn' | 'err'; label: string }> = {
  working: { variant: 'ok', label: 'connected · working' },
  untested: { variant: 'default', label: 'connected · not tested yet' },
  expired: { variant: 'warn', label: 'access refused' },
  error: { variant: 'err', label: 'connected · problem' },
};

/** The OllaBridge gateway's address when it runs on this computer (`ollabridge start`). */
const LOCAL_GATEWAY_URL = 'http://127.0.0.1:11435';

function OllaBridgePanel({ onChange, localAllowed }: { onChange: () => void; localAllowed: boolean }) {
  const status = useAsync(() => ollabridge.status(), []);
  const toast = useToast();
  const [code, setCode] = useState('');
  const [touched, setTouched] = useState(false);
  const [customServer, setCustomServer] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [toUnpair, setToUnpair] = useState<Connection | null>(null);
  const [diagnostics, setDiagnostics] = useState<{ id: string; report: Diagnostics } | null>(null);
  const [mode, setMode] = useState<'local' | 'cloud'>(localAllowed ? 'local' : 'cloud');

  const operatorDefault = status.data?.default_server_url ?? null;
  const defaultServer = operatorDefault ?? OLLABRIDGE_CLOUD_URL;
  const server = advanced && customServer.trim() ? customServer.trim() : defaultServer;
  const problem = pairingCodeProblem(code);

  const testPair = useAction(async (id: string) => {
    setDiagnostics(null);
    setDiagnostics({ id, report: await providers.test({ connection_id: id }) });
    status.reload();
    onChange();
  });
  const pair = useAction(async () => {
    // The operator's default is used when no address is sent; anything else is sent explicitly.
    const serverUrl = !advanced && operatorDefault ? undefined : server;
    const result = await ollabridge.pair(normalizePairingCode(code), serverUrl);
    toast(`Paired with ${result.server_url}`);
    setCode('');
    setTouched(false);
    setDiagnostics(null);
    status.reload();
    onChange();
  });

  const connections = status.data?.connections ?? [];
  return (
    <Panel title="OllaBridge · Preferred provider" actions={status.data && <Pill variant={connections.length ? 'ok' : 'default'}>{connections.length ? 'connected' : 'not connected'}</Pill>}>
      <div className="ag-stack" style={{ gap: 14 }}>
        {status.loading && <Loading padded={false} />}
        {status.error && <ErrorState error={status.error} onRetry={status.reload} />}
        {status.data && (
          <>
            {connections.map((c) => {
              const state = STATE_PILL[pairingState(c)];
              const report = diagnostics?.id === c.id ? diagnostics.report : null;
              return (
                <div key={c.id} style={{ border: `1px solid ${tokens.border}`, borderRadius: tokens.radius, padding: '10px 12px' }}>
                  <div className="ag-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                    <span style={{ flex: 1, minWidth: 180, fontSize: 13 }}>
                      <b style={{ fontWeight: 500 }}>{c.name}</b>{' '}
                      <span className="ag-mono ag-small" style={{ overflowWrap: 'anywhere' }}>{c.base_url}</span>
                    </span>
                    <Pill variant={state.variant}>{state.label}</Pill>
                    <DefaultControl connection={c} />
                    <Button size="sm" variant="ghost" onClick={() => void testPair.run(c.id)} disabled={testPair.busy}>
                      {testPair.busy ? 'Testing…' : 'Test connection'}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setToUnpair(c)}>{c.has_key ? 'Unpair' : 'Disconnect'}</Button>
                  </div>
                  {pairingState(c) === 'expired' && (
                    <div className="ag-small" style={{ marginTop: 8 }}>
                      {c.has_key
                        ? 'OllaBridge no longer accepts this pairing — it may have expired or been revoked. Pair again with a fresh code below: the same connection is refreshed, so agents that use it keep it.'
                        : 'OllaBridge refused this computer: it may no longer trust local requests. Check its authentication mode in the OllaBridge dashboard, or connect again below with a pairing code.'}
                    </div>
                  )}
                  {report && (
                    <>
                      <DiagnosticsView result={report} />
                      {report.models.length > 0 && (
                        <div className="ag-small" style={{ marginTop: 6 }}>
                          Models available: <span className="ag-mono">{report.models.slice(0, 12).join(', ')}</span>
                          {report.models.length > 12 && ` and ${report.models.length - 12} more`}
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
            <InlineError error={testPair.error} />
            {localAllowed && (
              <Segmented
                label="Where OllaBridge runs"
                value={mode}
                onChange={setMode}
                options={[
                  { id: 'local', label: 'On this computer' },
                  { id: 'cloud', label: 'OllaBridge Cloud' },
                ]}
              />
            )}
            {mode === 'local' ? (
              <LocalGatewayForm
                onConnected={() => {
                  setDiagnostics(null);
                  status.reload();
                  onChange();
                }}
              />
            ) : (
              <>
                <div className="ag-small">
                  Connect with Device Pairing — no API key to copy. The code is exchanged on this server for an access token, which is stored encrypted and
                  never shown again.
                </div>
                <ol style={{ margin: 0, paddingLeft: 20, fontSize: 13, lineHeight: 1.7, color: tokens.ink2 }}>
                  <li>
                    Open{' '}
                    <a href={`${server.replace(/\/$/, '')}/`} target="_blank" rel="noopener noreferrer" className="ag-link">
                      {server === OLLABRIDGE_CLOUD_URL ? 'OllaBridge Cloud' : server} <Icon name="external" size={11} />
                    </a>{' '}
                    and sign in.
                  </li>
                  <li>Create a fresh device pairing code.</li>
                  <li>Enter it below before it expires.</li>
                </ol>
                <form
                  className="ag-stack"
                  style={{ gap: 8 }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    setTouched(true);
                    if (!problem) void pair.run();
                  }}
                >
                  <div className="ag-row" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
                    <div style={{ flex: 1, minWidth: 200 }}>
                      <Field
                        label="Device pairing code"
                        htmlFor="ob-code"
                        hint={`${connections.length ? 'To pair again or with another server, enter a fresh code. ' : ''}Type it with or without the hyphen, for example ABCD-1234 or ABCD1234.`}
                        error={touched && problem ? problem : undefined}
                      >
                        <Input
                          id="ob-code"
                          value={code}
                          onChange={(e) => setCode(e.target.value)}
                          onBlur={() => setTouched(Boolean(code))}
                          placeholder="ABCD-1234"
                          className="ag-mono"
                          autoComplete="off"
                          spellCheck={false}
                          aria-invalid={touched && problem ? true : undefined}
                        />
                      </Field>
                    </div>
                    <Button type="submit" size="sm" variant="primary" disabled={!code.trim() || pair.busy} style={{ height: 36 }}>
                      {pair.busy ? 'Pairing…' : 'Pair'}
                    </Button>
                  </div>
                  <div className="ag-small">
                    Server: <span className="ag-mono">{server}</span>
                    {!advanced && (operatorDefault ? ' (set by this server)' : ' (OllaBridge Cloud)')}
                    {' · '}
                    <button
                      type="button"
                      onClick={() => setAdvanced((on) => !on)}
                      style={{ border: 'none', background: 'none', padding: 0, color: tokens.accent, cursor: 'pointer', font: 'inherit' }}
                    >
                      {advanced ? 'Use the default server' : 'Use a different OllaBridge server'}
                    </button>
                  </div>
                  {advanced && (
                    <Field label="OllaBridge server" htmlFor="ob-url" hint={`Self-hosted or another OllaBridge address. Default: ${defaultServer}`}>
                      <Input id="ob-url" value={customServer} onChange={(e) => setCustomServer(e.target.value)} placeholder="https://…" className="ag-mono" />
                    </Field>
                  )}
                  <InlineError error={pair.error} />
                </form>
              </>
            )}
          </>
        )}
      </div>
      {toUnpair && (
        <ConfirmDialog
          title={toUnpair.has_key ? 'Unpair OllaBridge?' : 'Disconnect OllaBridge?'}
          confirmLabel={toUnpair.has_key ? 'Unpair' : 'Disconnect'}
          danger
          onClose={() => setToUnpair(null)}
          onConfirm={async () => {
            await ollabridge.unpair(toUnpair.id);
            setDiagnostics(null);
            toast(toUnpair.has_key ? 'Unpaired' : 'Disconnected');
            status.reload();
            onChange();
          }}
        >
          {toUnpair.has_key ? 'The token is deleted. ' : ''}Agents using this connection stop working until you connect again or choose another model.
        </ConfirmDialog>
      )}
    </Panel>
  );
}

const NEEDS_TEXT: Record<LocalGateway['needs'], string> = {
  nothing: 'It trusts requests from this computer, so no key or code is needed.',
  pairing_code: 'It requires pairing. In the OllaBridge dashboard, open Pairing, generate a code and enter it here.',
  api_key: 'It requires one of its API keys. Enter one, or turn on local trust or pairing in the OllaBridge dashboard.',
};

/** Connect an OllaBridge gateway that runs on this computer (or the local network). */
function LocalGatewayForm({ onConnected }: { onConnected: () => void }) {
  const toast = useToast();
  const [serverUrl, setServerUrl] = useState(LOCAL_GATEWAY_URL);
  const [found, setFound] = useState<LocalGateway | null>(null);
  const [code, setCode] = useState('');
  const [apiKey, setApiKey] = useState('');
  const check = useAction(async () => {
    setFound(null);
    setFound(await ollabridge.checkLocal(serverUrl.trim()));
  });
  const connect = useAction(async () => {
    const result = await ollabridge.connectLocal({
      server_url: serverUrl.trim(),
      code: found?.needs === 'pairing_code' ? normalizePairingCode(code) : null,
      api_key: found?.needs === 'api_key' ? apiKey : null,
    });
    toast(`Connected to OllaBridge at ${result.server_url}`);
    setFound(null);
    setCode('');
    setApiKey('');
    onConnected();
  });
  const codeProblem = found?.needs === 'pairing_code' ? pairingCodeProblem(code) : null;
  const ready = found && (found.needs === 'nothing' || (found.needs === 'pairing_code' ? !codeProblem : apiKey.length > 0));

  return (
    <div className="ag-stack" style={{ gap: 10 }}>
      <div className="ag-small">
        Use the OllaBridge gateway running on this computer (<span className="ag-mono">ollabridge start</span>): its local models and every model it
        routes to become available to your agents.
      </div>
      <form
        className="ag-row"
        style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}
        onSubmit={(e) => {
          e.preventDefault();
          void check.run();
        }}
      >
        <div style={{ flex: '1 1 16rem' }}>
          <Field label="Gateway address" htmlFor="ob-local-url">
            <Input
              id="ob-local-url"
              value={serverUrl}
              onChange={(e) => {
                setServerUrl(e.target.value);
                setFound(null);
              }}
              className="ag-mono"
              spellCheck={false}
            />
          </Field>
        </div>
        <Button type="submit" size="sm" variant={found ? 'ghost' : 'primary'} disabled={serverUrl.trim().length < 8 || check.busy} style={{ height: 36 }}>
          {check.busy ? 'Looking…' : found ? 'Look again' : 'Look for OllaBridge'}
        </Button>
      </form>
      {namesLocalhost(serverUrl) && (
        <div className="ag-row ag-small" role="note" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span>
            If OllaBridge runs inside WSL on Windows, <span className="ag-mono">localhost</span> can make every request wait about 20 seconds.{' '}
            <span className="ag-mono">127.0.0.1</span> reaches the same gateway without the wait.
          </span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setServerUrl(withLoopbackAddress(serverUrl));
              setFound(null);
            }}
          >
            Use 127.0.0.1
          </Button>
        </div>
      )}
      <InlineError error={check.error} />
      {found && (
        <form
          className="ag-stack"
          style={{ gap: 10, border: `1px solid ${tokens.border}`, borderRadius: tokens.radius, padding: '10px 12px' }}
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) void connect.run();
          }}
        >
          <div style={{ fontSize: 13 }}>
            <b style={{ fontWeight: 500 }}>OllaBridge found</b> at <span className="ag-mono">{found.server_url}</span>{' '}
            <Pill>{found.auth_mode}</Pill>
          </div>
          <div className="ag-small">{NEEDS_TEXT[found.needs]}</div>
          {found.models.length > 0 && (
            <div className="ag-small">
              {found.models.length} model{found.models.length === 1 ? '' : 's'}: <span className="ag-mono">{found.models.slice(0, 8).join(', ')}</span>
              {found.models.length > 8 && ` and ${found.models.length - 8} more`}
            </div>
          )}
          {found.needs === 'pairing_code' && (
            <Field label="Pairing code" htmlFor="ob-local-code" error={code && codeProblem ? codeProblem : undefined}>
              <Input id="ob-local-code" value={code} onChange={(e) => setCode(e.target.value)} className="ag-mono" autoComplete="off" spellCheck={false} />
            </Field>
          )}
          {found.needs === 'api_key' && (
            <Field label="API key" htmlFor="ob-local-key" hint="Stored encrypted on this server and never shown again.">
              <Input id="ob-local-key" type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
            </Field>
          )}
          <div>
            <Button type="submit" size="sm" variant="primary" disabled={!ready || connect.busy}>
              {connect.busy ? 'Connecting…' : 'Connect'}
            </Button>
          </div>
          <InlineError error={connect.error} />
        </form>
      )}
    </div>
  );
}

/**
 * "Connect Hugging Face models": shown when this server's Hugging Face sign-in may also
 * grant inference access. A separate consent on Hugging Face; the token is stored like
 * any key, and requests are billed to the connected Hugging Face account.
 */
function HuggingFacePanel({ hf, connection, onDelete }: { hf: HuggingFaceInfo; connection: Connection | null; onDelete: (c: Connection) => void }) {
  const [params, setParams] = useSearchParams();
  const [outcome] = useState(() => HF_OUTCOME[params.get('hf') ?? params.get('hf_error') ?? ''] ?? null);
  useEffect(() => {
    if (!params.has('hf') && !params.has('hf_error')) return;
    const next = new URLSearchParams(params);
    next.delete('hf');
    next.delete('hf_error');
    setParams(next, { replace: true });
  }, [params, setParams]);

  return (
    <Panel title="Hugging Face models">
      <div className="ag-stack" style={{ gap: 12 }}>
        {outcome && (
          <div role={outcome.tone === 'ok' ? 'status' : 'alert'} className="ag-small" style={{ color: outcome.tone === 'ok' ? tokens.ok : outcome.tone === 'warn' ? tokens.warn : tokens.err }}>
            {outcome.text}
          </div>
        )}
        <div className="ag-small" style={{ color: tokens.ink3 }}>
          Run agents on open models through Hugging Face Inference Providers, with your Hugging Face account. Hugging Face asks you to allow inference
          calls; this is separate from signing in. Requests are billed to the Hugging Face account you connect (using any credits its plan includes), so they
          are not free.{' '}
          <a className="ag-link" href={HF_PRICING} target="_blank" rel="noreferrer">
            See pricing<span className="ag-sr-only"> (opens in a new tab)</span>
          </a>
        </div>
        {connection ? (
          <div className="ag-row" style={{ flexWrap: 'wrap', gap: 8 }}>
            <Pill variant="ok">connected</Pill>
            <span style={{ fontSize: 14 }}>{connection.name}</span>
            <span className="ag-grow" />
            {SESSION_IN_COOKIES && (
              <a className="ag-btn ag-btn-ghost ag-btn-sm" href={HF_CONNECT}>
                Reconnect
              </a>
            )}
            <Button size="sm" variant="ghost" onClick={() => onDelete(connection)}>
              Disconnect
            </Button>
          </div>
        ) : (
          SESSION_IN_COOKIES && (
            <div>
              <a className="ag-btn ag-btn-primary ag-btn-sm" href={HF_CONNECT}>
                Connect Hugging Face models
              </a>
            </div>
          )
        )}
        {!SESSION_IN_COOKIES && (
          <div className="ag-small">
            {connection ? 'Reconnect' : 'Connect'} from the web app: open this server in a browser, sign in with the same account and use this panel
            there. The connection then shows here too.
          </div>
        )}
        {connection && (
          <div className="ag-small">Hugging Face access expires after a while (8 hours by default on Spaces). When a run says the key was refused, reconnect.</div>
        )}
        {hf.recommended.length > 0 && (
          <div className="ag-small">
            Recommended (listed first when Hugging Face offers them):{' '}
            {hf.recommended.map((m, i) => (
              <span key={m} className="ag-mono">
                {i > 0 && ', '}
                {m}
              </span>
            ))}
          </div>
        )}
      </div>
    </Panel>
  );
}
