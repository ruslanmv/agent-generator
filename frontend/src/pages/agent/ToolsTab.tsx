// Tools, permissions and the secrets tools need. Changing tools saves a new version.

import { useEffect, useState } from 'react';
import { agents, secrets } from '@/api/endpoints';
import type { Spec } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { ToolsEditor } from '@/components/spec/SpecEditor';
import { ConfirmDialog } from '@/components/ui/Dialog';
import { ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { Page, Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { useCapabilities } from '@/lib/session';
import { useAction, useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';
import type { AgentTabProps } from './AgentWorkspace';

export function ToolsTab({ agent, onAgent }: AgentTabProps) {
  const { tools: catalog } = useCapabilities();
  const toast = useToast();
  const saved = agent.current_version?.spec ?? null;
  const [spec, setSpec] = useState<Spec | null>(saved);
  useEffect(() => setSpec(saved), [saved]);
  const dirty = spec !== null && JSON.stringify(spec) !== JSON.stringify(saved);

  const save = useAction(async () => {
    if (!spec) return;
    const updated = await agents.update(agent.id, { spec, note: 'Tools changed' });
    onAgent(updated);
    toast(`Saved as version ${updated.version}`);
  });

  if (!spec) return <Page><Notice tone="warn">This agent has no saved version.</Notice></Page>;

  return (
    <Page width={980}>
      <div className="ag-split">
        <div className="ag-stack" style={{ gap: 16 }}>
          <ToolsEditor spec={spec} onChange={setSpec} catalog={catalog} />
          {dirty && (
            <div
              className="ag-row"
              style={{ position: 'sticky', bottom: 0, background: tokens.panel, borderTop: `1px solid ${tokens.border}`, padding: '12px 0', justifyContent: 'flex-end', flexWrap: 'wrap' }}
            >
              <span className="ag-small" style={{ flex: 1 }}>Saving creates version {(agent.version ?? 0) + 1}. Earlier versions stay unchanged.</span>
              <InlineError error={save.error} />
              <Button variant="ghost" size="sm" onClick={() => setSpec(saved)} disabled={save.busy}>Discard</Button>
              <Button variant="primary" size="sm" onClick={() => void save.run()} disabled={save.busy}>
                {save.busy ? 'Saving…' : 'Save changes'}
              </Button>
            </div>
          )}
        </div>
        <SecretsPanel agentId={agent.id} />
      </div>
    </Page>
  );
}

const KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

function SecretsPanel({ agentId }: { agentId: string }) {
  const state = useAsync(() => secrets.list(agentId), [agentId]);
  const toast = useToast();
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState('');
  const [newKey, setNewKey] = useState('');
  const [toDelete, setToDelete] = useState<string | null>(null);

  const save = useAction(async (key: string) => {
    await secrets.set(agentId, key, value);
    setEditing(null);
    setValue('');
    setNewKey('');
    toast(`${key} saved`);
    state.reload();
  });

  if (state.loading) return <Panel title="Secrets"><Loading padded={false} /></Panel>;
  if (state.error || !state.data) return <Panel title="Secrets"><ErrorState error={state.error} onRetry={state.reload} /></Panel>;

  const set = new Set(state.data.items.map((i) => i.key));
  const keys = [...new Set([...state.data.required, ...state.data.items.map((i) => i.key)])];

  const form = (key: string) => (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (value) void save.run(key);
      }}
      className="ag-stack"
      style={{ gap: 8, marginTop: 8 }}
    >
      <Input type="password" autoComplete="off" aria-label={`Value for ${key}`} placeholder="Value" value={value} onChange={(e) => setValue(e.target.value)} />
      <InlineError error={save.error} />
      <div className="ag-row">
        <Button type="submit" size="sm" variant="primary" disabled={!value || save.busy}>Save</Button>
        <Button size="sm" variant="ghost" onClick={() => { setEditing(null); setValue(''); save.clearError(); }}>Cancel</Button>
      </div>
    </form>
  );

  return (
    <Panel title="Secrets">
      <div className="ag-small" style={{ marginBottom: 12 }}>
        Values are encrypted, never shown again, and never included in exports. Tools read them when the agent runs.
      </div>
      {keys.length === 0 && <div className="ag-small">This agent&apos;s tools need no secrets.</div>}
      {keys.map((key) => (
        <div key={key} style={{ borderTop: `1px solid ${tokens.border}`, padding: '10px 0' }}>
          <div className="ag-row" style={{ justifyContent: 'space-between' }}>
            <span className="ag-mono" style={{ fontSize: 12 }}>{key}</span>
            <span className="ag-row" style={{ gap: 6 }}>
              {set.has(key) ? <Pill variant="ok">set</Pill> : <Pill variant="warn">missing</Pill>}
              <Button size="sm" variant="ghost" iconOnly aria-label={`Set ${key}`} onClick={() => { setEditing(key); setValue(''); }}>
                <Icon name="edit" size={12} />
              </Button>
              {set.has(key) && (
                <Button size="sm" variant="ghost" iconOnly aria-label={`Delete ${key}`} onClick={() => setToDelete(key)}>
                  <Icon name="trash" size={12} />
                </Button>
              )}
            </span>
          </div>
          {editing === key && form(key)}
        </div>
      ))}
      <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: 10 }}>
        {editing === '__new' ? (
          <div className="ag-stack" style={{ gap: 6 }}>
            <Input aria-label="Secret name" placeholder="NAME_LIKE_THIS" value={newKey} onChange={(e) => setNewKey(e.target.value.toUpperCase())} />
            {newKey && !KEY_PATTERN.test(newKey) && <div style={{ fontSize: 12, color: tokens.err }}>Use capital letters, digits and underscores, starting with a letter.</div>}
            {KEY_PATTERN.test(newKey) && form(newKey)}
          </div>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => { setEditing('__new'); setValue(''); setNewKey(''); }}>
            <Icon name="plus" size={12} /> Add a secret
          </Button>
        )}
      </div>

      {toDelete && (
        <ConfirmDialog
          title={`Delete ${toDelete}?`}
          confirmLabel="Delete"
          danger
          onClose={() => setToDelete(null)}
          onConfirm={async () => {
            await secrets.remove(agentId, toDelete);
            toast(`${toDelete} deleted`);
            state.reload();
          }}
        >
          Tools that need this secret will stop working until you set it again.
        </ConfirmDialog>
      )}
    </Panel>
  );
}
