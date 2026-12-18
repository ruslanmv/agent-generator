// Project overview: what the agent does, whether it is ready, what it may access,
// the evidence behind the current version, recent runs and the next actions.

import { Link } from 'react-router-dom';
import { runs } from '@/api/endpoints';
import type { CatalogTool, Spec } from '@/api/types';
import { Icon, type IconName } from '@/components/icons/Icon';
import { Pill } from '@/components/primitives/Pill';
import { ErrorState, Loading, Notice } from '@/components/ui/feedback';
import { CopyButton, KeyValue, Page, Panel, RunStatusPill } from '@/components/ui/layout';
import { dateTime, timeAgo } from '@/lib/format';
import { destination, destinationPath, projectPath, type DestinationId } from '@/lib/navigation';
import { usePrefs } from '@/lib/prefs';
import { useCapabilities } from '@/lib/session';
import { catalogEntry, limitsOf, needsApproval, permissionsOf } from '@/lib/spec-edit';
import { useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';
import type { AgentTabProps } from './AgentWorkspace';

const ACTIONS: { id: DestinationId; verb: string }[] = [
  { id: 'run', verb: 'Run with live console' },
  { id: 'test', verb: 'Test with assertions' },
  { id: 'pipeline', verb: 'Edit the pipeline' },
  { id: 'export', verb: 'Export or publish' },
];

export function OverviewTab({ agent }: AgentTabProps) {
  const { developer } = usePrefs();
  const { tools: catalog } = useCapabilities();
  const version = agent.current_version;
  const spec = version?.spec;

  return (
    <Page width={1180}>
      <div className="ag-overview">
        <div className="ag-overview-grid">
          <div className="ag-stack ag-overview-main" style={{ gap: 20 }}>
            <Readiness agentId={agent.id} setup={agent.setup_needed} runnable={agent.runnable} />
            {spec && <WhatItDoes spec={spec} catalog={catalog} />}
            <RecentRuns agentId={agent.id} />
          </div>
          <div className="ag-stack" style={{ gap: 20 }}>
            <Panel title="Next steps" padded={false}>
              {ACTIONS.map(({ id, verb }) => {
                const d = destination(id);
                const disabled = (id === 'run' || id === 'test') && !agent.runnable;
                return (
                  <Link
                    key={id}
                    to={destinationPath(d, agent.id)}
                    className="ag-list-row ag-row"
                    style={{ padding: '12px 16px', gap: 12, opacity: disabled ? 0.55 : 1 }}
                    title={disabled ? 'This framework is export-only on this server' : d.description}
                  >
                    <span style={{ width: 30, height: 30, borderRadius: 8, background: tokens.accentHi, color: tokens.accentDim, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <Icon name={d.icon} size={15} />
                    </span>
                    <span className="ag-grow">
                      <span style={{ display: 'block', fontSize: 14, fontWeight: 500 }}>{d.label}</span>
                      <span className="ag-small">{disabled ? 'Export only on this server' : verb}</span>
                    </span>
                    <Icon name="chev-r" size={13} stroke={tokens.muted} />
                  </Link>
                );
              })}
            </Panel>
            {spec && <Permissions spec={spec} catalog={catalog} />}
            {version && (
              <Panel title="Version evidence">
                <div className="ag-stack" style={{ gap: 12 }}>
                  <KeyValue
                    rows={[
                      ['Version', `v${version.number}${version.note ? ` — ${version.note}` : ''}`],
                      ['Created', dateTime(version.created_at)],
                      ['Planner', version.planner ?? 'manual'],
                      ['Framework', agent.framework],
                      ['Model', agent.model ? `${agent.model}${agent.connection ? ` via ${agent.connection.name}` : ''}` : 'Not chosen'],
                      ['Engine / runtime', `${version.engine_version} / ${version.runtime_version}`],
                    ]}
                  />
                  <div>
                    <div className="ag-small" style={{ marginBottom: 4 }}>Specification hash (sha256)</div>
                    <div className="ag-row" style={{ gap: 8 }}>
                      <code className="ag-mono ag-truncate" style={{ fontSize: 11.5, flex: 1, color: tokens.ink2 }} title={version.spec_hash}>
                        {developer ? version.spec_hash : `${version.spec_hash.slice(0, 20)}…`}
                      </code>
                      <CopyButton text={version.spec_hash} />
                    </div>
                  </div>
                  <Validation errors={version.validation.errors ?? []} warnings={version.validation.warnings ?? []} />
                  <Link to={projectPath(agent.id, 'versions')} className="ag-link ag-small">All versions <Icon name="arrow" size={10} /></Link>
                </div>
              </Panel>
            )}
          </div>
        </div>
      </div>
    </Page>
  );
}

function Readiness({ agentId, setup, runnable }: { agentId: string; setup: string[]; runnable: boolean }) {
  if (!runnable) {
    return (
      <Notice tone="info" title="Export-only project">
        This framework is generated for export. Download it from <Link to={destinationPath(destination('export'), agentId)} className="ag-link">Export</Link> and run it in your own environment.
      </Notice>
    );
  }
  if (setup.length === 0) {
    return (
      <Notice tone="ok" title="Ready to run">
        The model, documents and secrets this agent needs are in place.
      </Notice>
    );
  }
  return (
    <Notice tone="warn" title={`${setup.length} step${setup.length > 1 ? 's' : ''} before this agent can run`}>
      <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
        {setup.map((item) => <li key={item}>{item}</li>)}
      </ul>
    </Notice>
  );
}

function WhatItDoes({ spec, catalog }: { spec: Spec; catalog: CatalogTool[] }) {
  const byId = new Map(spec.agents.map((a) => [a.id, a]));
  const toolTitle = (id: string) => catalog.find((c) => c.name === (spec.tools ?? []).find((t) => t.id === id)?.template)?.title ?? id;
  return (
    <Panel title="What it does" actions={<span className="ag-small">{spec.agents.length} agent{spec.agents.length > 1 ? 's' : ''} · {spec.tasks.length} task{spec.tasks.length > 1 ? 's' : ''}</span>}>
      <p className="ag-body" style={{ marginTop: 0 }}>{spec.description}</p>
      <ol style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 10 }}>
        {spec.tasks.map((task, i) => {
          const worker = byId.get(task.agent_id);
          return (
            <li key={task.id} className="ag-row" style={{ alignItems: 'flex-start', gap: 12 }}>
              <span className="ag-num" style={{ width: 24, height: 24, borderRadius: 7, background: tokens.surface, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, flexShrink: 0 }}>{i + 1}</span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 500 }}>{task.description}</div>
                <div className="ag-small">
                  {worker?.role ?? task.agent_id} · produces {task.expected_output}
                  {task.depends_on?.length ? ` · after ${task.depends_on.join(', ')}` : ''}
                </div>
                {worker?.tools?.length ? (
                  <div className="ag-row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                    {worker.tools.map((t) => <Pill key={t}>{toolTitle(t)}</Pill>)}
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

function Permissions({ spec, catalog }: { spec: Spec; catalog: CatalogTool[] }) {
  const perms = permissionsOf(spec);
  const limits = limitsOf(spec);
  const tools = spec.tools ?? [];
  const row = (icon: IconName, label: string, on: boolean, detail: string) => (
    <div className="ag-row" style={{ alignItems: 'flex-start', gap: 10, padding: '8px 0', borderBottom: `1px solid ${tokens.border}` }}>
      <Icon name={icon} size={15} stroke={on ? tokens.warn : tokens.ok} style={{ marginTop: 2 }} />
      <div className="ag-grow">
        <div style={{ fontSize: 13, fontWeight: 500 }}>{label}: {on ? 'allowed' : 'not allowed'}</div>
        <div className="ag-small">{detail}</div>
      </div>
    </div>
  );
  return (
    <Panel title="Permissions and limits" actions={<Icon name="shield" size={15} stroke={tokens.muted} />}>
      {row('globe', 'Network', perms.network, perms.network ? 'At least one tool reaches the network.' : 'No tool reaches the network.')}
      {row('edit', 'External changes', perms.external_write, perms.external_write ? 'A tool can send, post or write outside the agent.' : 'Nothing outside the agent can be changed.')}
      <div style={{ padding: '8px 0', borderBottom: `1px solid ${tokens.border}` }}>
        <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 4 }}>Human approval</div>
        {tools.filter((t) => needsApproval(spec, t, catalogEntry(catalog, t))).length === 0 ? (
          <div className="ag-small">No tool waits for approval.</div>
        ) : (
          <div className="ag-row" style={{ gap: 4, flexWrap: 'wrap' }}>
            {tools.filter((t) => needsApproval(spec, t, catalogEntry(catalog, t))).map((t) => (
              <Pill key={t.id} variant="warn">{catalogEntry(catalog, t)?.title ?? t.id}</Pill>
            ))}
          </div>
        )}
      </div>
      <div className="ag-small" style={{ paddingTop: 8 }}>
        Budget per run: {limits.max_steps} model turns per task · {limits.max_tool_calls} tool calls · {limits.timeout_seconds} s
      </div>
    </Panel>
  );
}

function Validation({ errors, warnings }: { errors: string[]; warnings: string[] }) {
  if (!errors.length && !warnings.length) {
    return <div className="ag-row ag-small" style={{ color: tokens.okFg }}><Icon name="check" size={13} /> Validated with no errors or warnings.</div>;
  }
  return (
    <div className="ag-stack" style={{ gap: 6 }}>
      {errors.map((e) => <div key={e} className="ag-row ag-small" style={{ color: tokens.errFg, alignItems: 'flex-start' }}><Icon name="warning" size={12} style={{ marginTop: 2 }} /> {e}</div>)}
      {warnings.map((w) => <div key={w} className="ag-row ag-small" style={{ color: tokens.warnFg, alignItems: 'flex-start' }}><Icon name="info" size={12} style={{ marginTop: 2 }} /> {w}</div>)}
    </div>
  );
}

function RecentRuns({ agentId }: { agentId: string }) {
  const list = useAsync(() => runs.list({ agentId, limit: 5 }), [agentId]);
  return (
    <Panel
      title="Recent runs"
      padded={false}
      actions={<Link to={projectPath(agentId, 'activity')} className="ag-link ag-small">All runs</Link>}
    >
      {list.loading && <div style={{ padding: 16 }}><Loading padded={false} /></div>}
      {list.error && <div style={{ padding: 16 }}><ErrorState error={list.error} onRetry={list.reload} /></div>}
      {list.data && list.data.length === 0 && <div className="ag-small" style={{ padding: 16 }}>No runs yet.</div>}
      {list.data?.map((r) => (
        <Link key={r.id} to={`/history/${r.id}`} className="ag-list-row ag-row" style={{ padding: '10px 16px', gap: 12 }}>
          <RunStatusPill status={r.status} />
          <span className="ag-grow ag-truncate" style={{ fontSize: 13 }}>{r.input || '—'}</span>
          <span className="ag-small" style={{ whiteSpace: 'nowrap' }}>{timeAgo(r.created_at)}</span>
        </Link>
      ))}
    </Panel>
  );
}
