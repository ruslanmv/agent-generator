// Frame for project-scoped pages (Pipeline, Run, Test Lab, Export, Runtime).
//
// `/section` without a project id opens the selected project, or asks which project to use.
// `/section/:agentId` loads that project; one that does not exist or belongs to someone
// else shows "not found" (the server answers 404 for both) and offers the picker.

import { useMemo, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useParams } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import type { Agent, AgentSummary } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { EmptyState, ErrorState, Loading } from '@/components/ui/feedback';
import { Page, PageHeader } from '@/components/ui/layout';
import { timeAgo } from '@/lib/format';
import { destination, destinationPath, projectPath, type DestinationId } from '@/lib/navigation';
import { usePrefs } from '@/lib/prefs';
import { useProjects, useSelectProject } from '@/lib/project-context';
import { useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';

export interface ProjectScopeProps {
  agent: Agent;
  /** Replace the loaded project after a change the server returned. */
  setAgent: (agent: Agent) => void;
  reload: () => void;
}

/** `/section`: open the selected project, or ask for one. */
export function ProjectPicker({ section, note }: { section: DestinationId; note?: (p: AgentSummary) => string | null }) {
  const d = destination(section);
  const { projects, projectId, loading, error, reload } = useProjects();
  const location = useLocation();
  const [query, setQuery] = useState('');

  if (projectId && projects?.some((p) => p.id === projectId)) {
    return <Navigate to={`${destinationPath(d, projectId)}${location.search}`} replace />;
  }
  const filtered = (projects ?? []).filter(
    (p) => !query || `${p.name} ${p.description}`.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <Page width={1080}>
      <PageHeader eyebrow={d.label} title="Choose a project" subtitle={d.description} />
      {error && <ErrorState error={error} onRetry={() => void reload()} title="Couldn't load your projects" />}
      {loading && !projects && <Loading label="Loading your projects…" />}
      {projects && projects.length === 0 && (
        <EmptyState
          icon="folder"
          title="No projects yet"
          action={<Link to="/create" className="ag-btn ag-btn-primary"><Icon name="plus" size={14} /> Create an agent</Link>}
        >
          {d.label} works on one of your agents. Create one first.
        </EmptyState>
      )}
      {projects && projects.length > 0 && (
        <div className="ag-stack">
          {projects.length > 6 && (
            <div style={{ maxWidth: 360 }}>
              <Input placeholder="Find a project…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Find a project" />
            </div>
          )}
          <div className="ag-cards">
            {filtered.map((p) => {
              const extra = note?.(p);
              return (
                <Link key={p.id} to={destinationPath(d, p.id)} className="ag-card">
                  <div className="ag-row" style={{ justifyContent: 'space-between' }}>
                    <span className="ag-h4 ag-truncate">{p.name}</span>
                    {p.runnable ? <Pill variant="ok">runs here</Pill> : <Pill>export only</Pill>}
                  </div>
                  <div className="ag-small" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                    {p.description || 'No description.'}
                  </div>
                  <div className="ag-small ag-row" style={{ gap: 6 }}>
                    <span className="ag-mono">{p.framework}</span>·<span>v{p.version ?? '–'}</span>·<span>updated {timeAgo(p.updated_at)}</span>
                  </div>
                  {extra && <div className="ag-small" style={{ color: tokens.warnFg }}>{extra}</div>}
                </Link>
              );
            })}
          </div>
        </div>
      )}
    </Page>
  );
}

/** Load the project in the address, keep it selected, and render the page for it. */
export function ProjectScope({
  section,
  children,
  actions,
  fullBleed = false,
}: {
  section: DestinationId;
  children: (props: ProjectScopeProps) => ReactNode;
  actions?: (agent: Agent) => ReactNode;
  /** Let the page use the whole content area (canvas, console) instead of a centred column. */
  fullBleed?: boolean;
}) {
  const { agentId = '' } = useParams();
  useSelectProject(agentId);
  const state = useAsync(() => agents.get(agentId), [agentId]);
  const d = destination(section);

  if (state.loading && !state.data) return <Page><Loading label="Loading project…" /></Page>;
  if (state.error || !state.data) {
    return (
      <Page width={720}>
        <ErrorState error={state.error ?? 'Not found'} onRetry={state.reload} title="Couldn't open this project" />
        <p className="ag-body" style={{ marginTop: 16 }}>
          <Link to={d.path} className="ag-link">Choose another project</Link>
        </p>
      </Page>
    );
  }
  const agent = state.data;
  const props: ProjectScopeProps = { agent, setAgent: state.setData, reload: state.reload };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100%', height: fullBleed ? '100%' : undefined }}>
      <ProjectBar agent={agent} section={section} actions={actions?.(agent)} />
      <div style={{ flex: 1, minHeight: 0, display: fullBleed ? 'flex' : 'block', flexDirection: 'column' }}>{children(props)}</div>
    </div>
  );
}

const JUMPS: DestinationId[] = ['pipeline', 'run', 'test', 'export', 'runtime'];

/** Project name, version and readiness, with links to the project's other workspaces. */
export function ProjectBar({ agent, section, actions }: { agent: Agent; section: DestinationId; actions?: ReactNode }) {
  const { developer } = usePrefs();
  const hash = agent.current_version?.spec_hash;
  const jumps = useMemo(() => JUMPS.filter((id) => id !== section).map(destination), [section]);
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        flexWrap: 'wrap',
        padding: '12px 24px',
        borderBottom: `1px solid ${tokens.border}`,
        background: tokens.panel,
      }}
    >
      <div style={{ minWidth: 0, flex: '1 1 260px' }}>
        <div className="ag-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Link to={projectPath(agent.id)} className="ag-h3 ag-truncate" style={{ maxWidth: 420 }}>{agent.name}</Link>
          <Pill mono>v{agent.version ?? '–'}</Pill>
          {agent.runnable ? <Pill variant="ok">runs here</Pill> : <Pill variant="warn">export only</Pill>}
          {agent.published && <Pill variant="accent">published</Pill>}
        </div>
        {developer && (
          <div className="ag-small ag-mono ag-truncate" style={{ marginTop: 2 }}>
            {agent.framework} · {agent.id}{hash ? ` · sha256 ${hash.slice(0, 16)}…` : ''}
          </div>
        )}
      </div>
      <div className="ag-row" style={{ gap: 4, flexWrap: 'wrap' }}>
        {jumps.map((d) => (
          <Link key={d.id} to={destinationPath(d, agent.id)} className="ag-btn ag-btn-quiet ag-btn-sm" title={d.description}>
            <Icon name={d.icon} size={13} /> <span className="ag-hide-narrow">{d.label}</span>
          </Link>
        ))}
        {actions}
      </div>
    </div>
  );
}

/** A page section that only makes sense for runnable agents. */
export function NotRunnable({ agent, what }: { agent: Agent; what: string }) {
  return (
    <EmptyState icon="info" title={`${what} needs an agent that runs here`}>
      {agent.name} is a <span className="ag-mono">{agent.framework}</span> project. It can be exported and run
      elsewhere, but this server runs only LangGraph agents. Duplicate it as a LangGraph agent from Create to run it here.
    </EmptyState>
  );
}
