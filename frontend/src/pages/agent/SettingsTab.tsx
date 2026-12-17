// Name, model, publishing, export and deletion for one agent.

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import type { Publish } from '@/api/types';
import { ModelPicker, type ModelChoice } from '@/components/ModelPicker';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Checkbox, Input } from '@/components/primitives/Input';
import { ConfirmDialog, Dialog } from '@/components/ui/Dialog';
import { ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { Field, Select } from '@/components/ui/forms';
import { CodeBlock, CopyButton, KeyValue, Page, Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { dateTime } from '@/lib/format';
import { fs } from '@/lib/platform';
import { useCapabilities } from '@/lib/session';
import { setModel } from '@/lib/spec-edit';
import { useAction, useAsync } from '@/lib/useAsync';
import type { AgentTabProps } from './AgentWorkspace';

export function SettingsTab(props: AgentTabProps) {
  return (
    <Page width={820}>
      <div className="ag-stack" style={{ gap: 20 }}>
        <NameAndModel {...props} />
        <PublishPanel {...props} />
        <ExportPanel {...props} />
        <DangerZone {...props} />
      </div>
    </Page>
  );
}

function NameAndModel({ agent, onAgent }: AgentTabProps) {
  const toast = useToast();
  const spec = agent.current_version?.spec;
  const [name, setName] = useState(agent.name);
  const [choice, setChoice] = useState<ModelChoice>({ connectionId: agent.connection_id ?? '', model: spec?.llm?.model ?? '' });
  useEffect(() => {
    setName(agent.name);
    setChoice({ connectionId: agent.connection_id ?? '', model: agent.current_version?.spec.llm?.model ?? '' });
  }, [agent]);
  const onChoice = useCallback((c: ModelChoice) => setChoice(c), []);

  const modelChanged = Boolean(spec && choice.model && choice.model !== (spec.llm?.model ?? ''));
  const dirty = name.trim() !== agent.name || choice.connectionId !== (agent.connection_id ?? '') || modelChanged;

  const save = useAction(async () => {
    const updated = await agents.update(agent.id, {
      name: name.trim() !== agent.name ? name.trim() : null,
      connection_id: choice.connectionId !== (agent.connection_id ?? '') ? choice.connectionId : null,
      spec: modelChanged && spec ? setModel(spec, choice.model) : null,
      note: modelChanged ? `Model changed to ${choice.model}` : null,
    });
    onAgent(updated);
    toast('Settings saved');
  });

  return (
    <Panel title="Name and model">
      <div className="ag-stack">
        <Field label="Name" htmlFor="agent-name">
          <Input id="agent-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </Field>
        <ModelPicker value={choice} onChange={onChoice} allowNone noneLabel="No connection" />
        {modelChanged && <div className="ag-small">Changing the model saves a new version of the agent.</div>}
        <InlineError error={save.error} />
        <div className="ag-row" style={{ justifyContent: 'flex-end' }}>
          <Button size="sm" variant="primary" disabled={!dirty || !name.trim() || save.busy} onClick={() => void save.run()}>
            {save.busy ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </div>
    </Panel>
  );
}

function PublishPanel({ agent, reload }: AgentTabProps) {
  const capabilities = useCapabilities();
  const toast = useToast();
  const status = useAsync(() => agents.publishStatus(agent.id), [agent.id]);
  const [issued, setIssued] = useState<Publish | null>(null);
  const [confirm, setConfirm] = useState<'rotate' | 'unpublish' | null>(null);
  const publish = useAction(async () => {
    const result = await agents.publish(agent.id);
    setIssued(result);
    status.setData(result);
    reload();
  });
  const apiTarget = capabilities.publish_targets.find((t) => t.id === 'api');

  if (!agent.runnable) {
    return (
      <Panel title="Publish as an API">
        <Notice>Only agents that run in this app (LangGraph) can be published. Export this one and run it yourself.</Notice>
      </Panel>
    );
  }
  if (apiTarget && !apiTarget.available) {
    return (
      <Panel title="Publish as an API">
        <Notice tone="warn">{apiTarget.reason ?? 'Publishing is not available on this server.'}</Notice>
      </Panel>
    );
  }

  return (
    <Panel title="Publish as an API">
      {status.loading && <Loading padded={false} />}
      {status.error && <ErrorState error={status.error} onRetry={status.reload} />}
      {status.data && (
        <div className="ag-stack">
          <div className="ag-small">
            Other programs can run this agent with an API key. Each call runs the current version and appears in Activity. The key is shown once.
          </div>
          {status.data.published ? (
            <>
              <KeyValue
                rows={[
                  ['Endpoint', <span className="ag-mono" key="e">{status.data.endpoint}</span>],
                  ['Key', <span className="ag-mono" key="k">agk_…{status.data.key_hint}</span>],
                  ['Published', dateTime(status.data.published_at)],
                ]}
              />
              <div className="ag-row">
                <Button size="sm" variant="ghost" onClick={() => setConfirm('rotate')}>
                  <Icon name="refresh" size={12} /> New key
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirm('unpublish')}>
                  Stop publishing
                </Button>
              </div>
            </>
          ) : (
            <div>
              <Button size="sm" variant="primary" disabled={publish.busy} onClick={() => void publish.run()}>
                {publish.busy ? 'Publishing…' : 'Publish'}
              </Button>
            </div>
          )}
          <InlineError error={publish.error} />
        </div>
      )}

      {issued?.api_key && (
        <Dialog
          title="Your API key"
          onClose={() => setIssued(null)}
          width={680}
          footer={<Button size="sm" variant="primary" onClick={() => setIssued(null)}>I saved it</Button>}
        >
          <div className="ag-stack">
            <Notice tone="warn">Copy the key now. It is stored only as a hash and cannot be shown again.</Notice>
            <div className="ag-row" style={{ flexWrap: 'wrap' }}>
              <code className="ag-mono" style={{ fontSize: 13, overflowWrap: 'anywhere' }}>{issued.api_key}</code>
              <CopyButton text={issued.api_key} />
            </div>
            <div className="ag-cap">Example</div>
            <CodeBlock>{`curl -X POST ${issued.endpoint} \\
  -H "Authorization: Bearer ${issued.api_key}" \\
  -H "Content-Type: application/json" \\
  -d '{"input": "your request"}'

# then poll the run it returns:
curl ${issued.endpoint}/<run id> -H "Authorization: Bearer ${issued.api_key}"`}</CodeBlock>
          </div>
        </Dialog>
      )}
      {confirm && (
        <ConfirmDialog
          title={confirm === 'rotate' ? 'Issue a new key?' : 'Stop publishing?'}
          confirmLabel={confirm === 'rotate' ? 'Issue new key' : 'Stop publishing'}
          danger={confirm === 'unpublish'}
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            if (confirm === 'rotate') {
              const result = await agents.publish(agent.id);
              setIssued(result);
              status.setData(result);
            } else {
              status.setData(await agents.unpublish(agent.id));
              toast('No longer published');
            }
            reload();
          }}
        >
          {confirm === 'rotate'
            ? 'The current key stops working immediately. Programs using it need the new key.'
            : 'The endpoint stops accepting calls and the key stops working.'}
        </ConfirmDialog>
      )}
    </Panel>
  );
}

function ExportPanel({ agent }: AgentTabProps) {
  const versions = useAsync(() => agents.versions(agent.id), [agent.id, agent.version]);
  const [version, setVersion] = useState<number | ''>('');
  const [withDocs, setWithDocs] = useState(false);
  const toast = useToast();
  const download = useAction(async () => {
    const file = await agents.export(agent.id, { version: version || undefined, includeKnowledge: withDocs });
    await fs.saveFile(file.filename, file.bytes, 'application/zip');
    toast(`Downloaded ${file.filename}`);
  });
  return (
    <Panel title="Export the project">
      <div className="ag-stack">
        <div className="ag-small">
          A ZIP with a normal Python project: source, tests, Dockerfile, README, version constraints and a manifest with checksums. No secrets are included. It runs without this app.
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 240px) 1fr', gap: 12, alignItems: 'end' }}>
          <Field label="Version" htmlFor="export-version">
            <Select id="export-version" value={version} onChange={(e) => setVersion(e.target.value ? Number(e.target.value) : '')}>
              <option value="">Current (v{agent.version})</option>
              {versions.data?.filter((v) => v.number !== agent.version).map((v) => (
                <option key={v.id} value={v.number}>Version {v.number}</option>
              ))}
            </Select>
          </Field>
          <label className="ag-row" style={{ fontSize: 13, cursor: 'pointer', height: 36 }}>
            <Checkbox checked={withDocs} onChange={setWithDocs} /> Include the document index (your uploaded content)
          </label>
        </div>
        <InlineError error={download.error} />
        <div>
          <Button size="sm" onClick={() => void download.run()} disabled={download.busy}>
            <Icon name="download" size={13} /> {download.busy ? 'Preparing…' : 'Download ZIP'}
          </Button>
        </div>
      </div>
    </Panel>
  );
}

function DangerZone({ agent }: AgentTabProps) {
  const navigate = useNavigate();
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  return (
    <Panel title="Delete agent">
      <div className="ag-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <div className="ag-small" style={{ maxWidth: 520 }}>
          Deletes the agent, all its versions, documents, secrets, runs and its published endpoint. This cannot be undone.
        </div>
        <Button size="sm" variant="danger" onClick={() => setConfirm(true)}>Delete agent</Button>
      </div>
      {confirm && (
        <ConfirmDialog
          title={`Delete ${agent.name}?`}
          confirmLabel="Delete forever"
          danger
          onClose={() => setConfirm(false)}
          onConfirm={async () => {
            await agents.remove(agent.id);
            toast('Agent deleted');
            navigate('/agents');
          }}
        >
          Everything that belongs to this agent is deleted. Export it first if you want to keep the code.
        </ConfirmDialog>
      )}
    </Panel>
  );
}
