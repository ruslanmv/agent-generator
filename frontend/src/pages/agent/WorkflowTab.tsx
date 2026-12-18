// How the agent works: its steps in order and (Developer mode) the full specification.
// Generated files and versions have their own tabs (FilesTab, VersionsTab).

import { useEffect, useState } from 'react';
import { agents } from '@/api/endpoints';
import type { Spec, Version } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Pill } from '@/components/primitives/Pill';
import { SpecJson } from '@/components/spec/SpecEditor';
import { ConfirmDialog, Dialog } from '@/components/ui/Dialog';
import { ErrorState, InlineError, Loading } from '@/components/ui/feedback';
import { CodeBlock, Page, Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { bytes, timeAgo } from '@/lib/format';
import { usePrefs } from '@/lib/prefs';
import { useCapabilities } from '@/lib/session';
import { useAction, useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';
import type { AgentTabProps } from './AgentWorkspace';

export function WorkflowTab({ agent, onAgent }: AgentTabProps) {
  const { developer } = usePrefs();
  const spec = agent.current_version?.spec;
  if (!spec) return <Page><ErrorState error="This agent has no saved version." /></Page>;
  return (
    <Page width={980}>
      <div className="ag-stack" style={{ gap: 20 }}>
        <Steps spec={spec} />
        {developer ? (
          <SpecEdit agentId={agent.id} spec={spec} onAgent={onAgent} />
        ) : (
          <div className="ag-small">Switch to Developer mode to see and edit the full specification, or open the Pipeline to edit the graph.</div>
        )}
      </div>
    </Page>
  );
}

function Steps({ spec }: { spec: Spec }) {
  const { tools: catalog } = useCapabilities();
  const agentsById = new Map(spec.agents.map((a) => [a.id, a]));
  const toolTitle = (id: string) => {
    const entry = (spec.tools ?? []).find((t) => t.id === id);
    return catalog.find((c) => c.name === entry?.template)?.title ?? id;
  };
  return (
    <Panel title="How it works">
      {spec.instructions && (
        <div style={{ background: tokens.surface, padding: 12, fontSize: 13, color: tokens.ink2, marginBottom: 16, whiteSpace: 'pre-wrap' }}>
          <div className="ag-cap" style={{ marginBottom: 4 }}>Instructions</div>
          {spec.instructions}
        </div>
      )}
      <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {spec.tasks.map((task, i) => {
          const worker = agentsById.get(task.agent_id);
          return (
            <li key={task.id} style={{ display: 'flex', gap: 14 }}>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                <span
                  className="ag-mono"
                  style={{ width: 26, height: 26, border: `1px solid ${tokens.ink}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, flexShrink: 0 }}
                >
                  {i + 1}
                </span>
                {i < spec.tasks.length - 1 && <span style={{ flex: 1, width: 1, background: tokens.borderStrong, minHeight: 18 }} />}
              </div>
              <div style={{ paddingBottom: 18, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 500 }}>{task.description}</div>
                <div className="ag-small" style={{ marginTop: 2 }}>
                  {worker ? `${worker.role} — ${worker.goal}` : task.agent_id} · produces: {task.expected_output}
                </div>
                {worker?.tools?.length ? (
                  <div className="ag-row" style={{ flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                    {worker.tools.map((t) => <Pill key={t}>{toolTitle(t)}</Pill>)}
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      <div className="ag-small">
        Limits: {spec.limits?.max_steps ?? 8} model turns per step · {spec.limits?.max_tool_calls ?? 16} tool calls · {spec.limits?.timeout_seconds ?? 300} s per run
      </div>
    </Panel>
  );
}

function SpecEdit({ agentId, spec, onAgent }: { agentId: string; spec: Spec; onAgent: AgentTabProps['onAgent'] }) {
  const toast = useToast();
  const [draft, setDraft] = useState<Spec>(spec);
  useEffect(() => setDraft(spec), [spec]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(spec);
  const save = useAction(async () => {
    const updated = await agents.update(agentId, { spec: draft, note: 'Edited specification' });
    onAgent(updated);
    toast(`Saved as version ${updated.version}`);
  });
  return (
    <div className="ag-stack" style={{ gap: 8 }}>
      <SpecJson spec={draft} onChange={setDraft} />
      {dirty && (
        <div className="ag-row" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <InlineError error={save.error} />
          <Button size="sm" variant="ghost" onClick={() => setDraft(spec)}>Discard</Button>
          <Button size="sm" variant="primary" disabled={save.busy} onClick={() => void save.run()}>
            {save.busy ? 'Validating…' : 'Save as new version'}
          </Button>
        </div>
      )}
    </div>
  );
}

export function Files({ agentId }: { agentId: string }) {
  const files = useAsync(() => agents.files(agentId), [agentId]);
  const [open, setOpen] = useState<string | null>(null);
  const content = useAsync(() => (open ? agents.file(agentId, open) : Promise.resolve(null)), [agentId, open]);
  return (
    <Panel title="Generated project files" padded={false}>
      {files.loading && <div style={{ padding: 16 }}><Loading padded={false} /></div>}
      {files.error && <div style={{ padding: 16 }}><ErrorState error={files.error} onRetry={files.reload} /></div>}
      {files.data && (
        <div style={{ maxHeight: 280, overflow: 'auto' }}>
          {files.data.map((f) => (
            <button
              key={f.path}
              type="button"
              onClick={() => setOpen(f.path)}
              className="ag-list-row"
              style={{ display: 'flex', width: '100%', gap: 10, padding: '7px 16px', border: 'none', background: open === f.path ? tokens.surface : 'transparent', cursor: 'pointer', textAlign: 'left' }}
            >
              <span className="ag-mono" style={{ fontSize: 12, flex: 1, overflowWrap: 'anywhere' }}>{f.path}</span>
              <span className="ag-small">{bytes(f.size)}</span>
            </button>
          ))}
        </div>
      )}
      {open && (
        <Dialog title={open} onClose={() => setOpen(null)} width={900}>
          {content.loading && <Loading padded={false} />}
          {content.error && <ErrorState error={content.error} />}
          {content.data && <CodeBlock maxHeight={560}>{content.data.content}</CodeBlock>}
        </Dialog>
      )}
    </Panel>
  );
}

export function Versions({ agentId, current, onAgent }: { agentId: string; current: number; onAgent: AgentTabProps['onAgent'] }) {
  const { developer } = usePrefs();
  const toast = useToast();
  const list = useAsync(() => agents.versions(agentId), [agentId, current]);
  const [restore, setRestore] = useState<Version | null>(null);
  const [view, setView] = useState<number | null>(null);
  const detail = useAsync(() => (view ? agents.version(agentId, view) : Promise.resolve(null)), [agentId, view]);

  return (
    <Panel title="Versions" padded={false}>
      {list.loading && <div style={{ padding: 16 }}><Loading padded={false} /></div>}
      {list.error && <div style={{ padding: 16 }}><ErrorState error={list.error} onRetry={list.reload} /></div>}
      {list.data?.map((v) => (
        <div key={v.id} className="ag-list-row" style={{ padding: '10px 16px' }}>
          <div className="ag-row" style={{ justifyContent: 'space-between' }}>
            <span style={{ fontSize: 14, fontWeight: 500 }}>
              Version {v.number} {v.number === current && <Pill variant="accent">current</Pill>}
            </span>
            <span className="ag-small">{timeAgo(v.created_at)}</span>
          </div>
          <div className="ag-small" style={{ marginTop: 2 }}>
            {v.note ?? (v.planner ? `Created (${v.planner})` : 'Created')}
            {developer && <span className="ag-mono"> · {v.spec_hash.slice(0, 12)}</span>}
          </div>
          <div className="ag-row" style={{ marginTop: 6, gap: 6 }}>
            {developer && (
              <Button size="sm" variant="ghost" onClick={() => setView(v.number)}>
                <Icon name="eye" size={12} /> View
              </Button>
            )}
            {v.number !== current && (
              <Button size="sm" variant="ghost" onClick={() => setRestore(v)}>
                <Icon name="history" size={12} /> Restore
              </Button>
            )}
          </div>
        </div>
      ))}
      {restore && (
        <ConfirmDialog
          title={`Restore version ${restore.number}?`}
          confirmLabel="Restore"
          onClose={() => setRestore(null)}
          onConfirm={async () => {
            const updated = await agents.restore(agentId, restore.number);
            onAgent(updated);
            toast(`Restored as version ${updated.version}`);
          }}
        >
          This creates a new version with the same specification as version {restore.number}. No version is deleted or changed.
        </ConfirmDialog>
      )}
      {view && (
        <Dialog title={`Version ${view}`} onClose={() => setView(null)} width={820}>
          {detail.loading && <Loading padded={false} />}
          {detail.error && <ErrorState error={detail.error} />}
          {detail.data && (
            <div className="ag-stack" style={{ gap: 10 }}>
              <div className="ag-small ag-mono">
                sha256 {detail.data.spec_hash} · engine {detail.data.engine_version} · runtime {detail.data.runtime_version}
              </div>
              <CodeBlock maxHeight={480}>{JSON.stringify(detail.data.spec, null, 2)}</CodeBlock>
            </div>
          )}
        </Dialog>
      )}
    </Panel>
  );
}
