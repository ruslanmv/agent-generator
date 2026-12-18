// Name, model, a summary of export and publishing (done in the Export center) and deletion.

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import { ModelPicker, type ModelChoice } from '@/components/ModelPicker';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { ConfirmDialog } from '@/components/ui/Dialog';
import { ErrorState, InlineError, Loading } from '@/components/ui/feedback';
import { Field } from '@/components/ui/forms';
import { KeyValue, Page, Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { dateTime } from '@/lib/format';
import { destination, destinationPath } from '@/lib/navigation';
import { setModel } from '@/lib/spec-edit';
import { useProjects } from '@/lib/project-context';
import { useAction, useAsync } from '@/lib/useAsync';
import type { AgentTabProps } from './AgentWorkspace';

export function SettingsTab(props: AgentTabProps) {
  return (
    <Page width={820}>
      <div className="ag-stack" style={{ gap: 20 }}>
        <NameAndModel {...props} />
        <ExportAndPublish {...props} />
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

/** Publishing and export live in the Export center; this shows where things stand. */
function ExportAndPublish({ agent }: AgentTabProps) {
  const status = useAsync(() => agents.publishStatus(agent.id), [agent.id]);
  const exportPath = destinationPath(destination('export'), agent.id);
  return (
    <Panel title="Export and publishing">
      <div className="ag-stack">
        <div className="ag-small">
          Download a version as a project, VS Code workspace or Colab notebook, publish it as an API endpoint pinned to one version, or prepare a Hugging
          Face Space or a container in the Export center.
        </div>
        {status.loading && <Loading padded={false} />}
        {status.error && <ErrorState error={status.error} onRetry={status.reload} title="Couldn't load the publishing status" />}
        {status.data && (
          <KeyValue
            rows={[
              [
                'API endpoint',
                status.data.published
                  ? status.data.pinned
                    ? `Published, serving version ${status.data.version}`
                    : 'Published, following the current version (publish again to pin one)'
                  : 'Not published',
              ],
              ...(status.data.published
                ? ([
                    ['Key', <span className="ag-mono" key="k">agk_…{status.data.key_hint}</span>],
                    ['Published', dateTime(status.data.published_at)],
                  ] as [ReactNode, ReactNode][])
                : []),
            ]}
          />
        )}
        <div className="ag-row" style={{ flexWrap: 'wrap' }}>
          <Link to={exportPath} className="ag-btn ag-btn-primary ag-btn-sm">
            <Icon name="download" size={13} /> Export center
          </Link>
          <Link to={`${exportPath}?target=api`} className="ag-btn ag-btn-ghost ag-btn-sm">
            <Icon name="rocket" size={13} /> {status.data?.published ? 'Manage the API endpoint' : 'Publish as an API'}
          </Link>
          <Link to={destinationPath(destination('runtime'), agent.id)} className="ag-btn ag-btn-ghost ag-btn-sm">
            <Icon name="cube" size={13} /> Container workspace
          </Link>
        </div>
      </div>
    </Panel>
  );
}

function DangerZone({ agent }: AgentTabProps) {
  const projects = useProjects();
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
            await projects.reload();
            navigate('/projects');
          }}
        >
          Everything that belongs to this agent is deleted. Export it first if you want to keep the code.
        </ConfirmDialog>
      )}
    </Panel>
  );
}
