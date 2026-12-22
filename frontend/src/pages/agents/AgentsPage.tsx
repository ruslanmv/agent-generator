// Projects: every agent the user owns, with search, filters, sort, grid or list view,
// duplicate and delete. Filters live in the address bar, so a filtered view can be
// bookmarked or shared with yourself; the grid/list choice is remembered per browser.

import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import type { AgentSummary } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { GettingStarted } from '@/components/onboarding/GettingStarted';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { ConfirmDialog } from '@/components/ui/Dialog';
import { EmptyState, ErrorState, InlineError, Loading } from '@/components/ui/feedback';
import { Segmented, Select } from '@/components/ui/forms';
import { Page, PageHeader } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { timeAgo } from '@/lib/format';
import { agentHome } from '@/lib/navigation';
import { usePrefs } from '@/lib/prefs';
import { useProjects } from '@/lib/project-context';
import { useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';

// The list endpoint is asked for this many (see api/endpoints.ts).
const LIMIT = 200;
const VIEW_KEY = 'ag.projects.view';

type Status = 'all' | 'runs' | 'export' | 'no_model' | 'published';
type Sort = 'updated' | 'created' | 'name';
type View = 'grid' | 'list';

const STATUS_OPTIONS: { id: Status; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'runs', label: 'Runs here' },
  { id: 'export', label: 'Export only' },
  { id: 'no_model', label: 'Needs a model' },
  { id: 'published', label: 'Published' },
];

const FRAMEWORK_NAMES: Record<string, string> = {
  langgraph: 'LangGraph',
  crewai: 'CrewAI',
  crewai_flow: 'CrewAI Flow',
  react: 'ReAct',
  watsonx_orchestrate: 'watsonx Orchestrate',
};

function matchesStatus(agent: AgentSummary, status: Status): boolean {
  if (status === 'runs') return agent.runnable;
  if (status === 'export') return !agent.runnable;
  if (status === 'no_model') return agent.runnable && !agent.connection_id;
  if (status === 'published') return agent.published;
  return true;
}

function storedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

export function AgentsPage() {
  const [params, setParams] = useSearchParams();
  const query = params.get('q') ?? '';
  const status = (STATUS_OPTIONS.some((o) => o.id === params.get('status')) ? params.get('status') : 'all') as Status;
  const sort = (['updated', 'created', 'name'].includes(params.get('sort') ?? '') ? params.get('sort') : 'updated') as Sort;
  const framework = params.get('framework') ?? '';
  const [view, setViewState] = useState<View>(storedView);
  const setView = (next: View) => {
    setViewState(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      /* unavailable */
    }
  };
  const setParam = (key: string, value: string, fallback = '') => {
    const next = new URLSearchParams(params);
    if (!value || value === fallback) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };

  const [typed, setTyped] = useState(query);
  useEffect(() => setTyped(query), [query]);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (typed.trim() !== query) setParam('q', typed.trim());
    }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the typed text drives this
  }, [typed]);

  const list = useAsync(() => agents.list(query || undefined), [query]);
  const navigate = useNavigate();
  const toast = useToast();
  const [toDelete, setToDelete] = useState<AgentSummary | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const projects = useProjects();

  const frameworks = useMemo(() => [...new Set((list.data ?? []).map((a) => a.framework))].sort(), [list.data]);
  const shown = useMemo(() => {
    const rows = (list.data ?? []).filter((a) => matchesStatus(a, status) && (!framework || a.framework === framework));
    const sorted = [...rows];
    if (sort === 'name') sorted.sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === 'created') sorted.sort((a, b) => b.created_at.localeCompare(a.created_at));
    else sorted.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return sorted;
  }, [list.data, status, framework, sort]);
  const filtered = Boolean(query || status !== 'all' || framework);

  const duplicate = async (agent: AgentSummary) => {
    setActionError(null);
    try {
      const copy = await agents.duplicate(agent.id);
      toast(`Created ${copy.name}`);
      void projects.reload();
      navigate(`/projects/${copy.id}`);
    } catch (err) {
      setActionError(err);
    }
  };

  return (
    <Page>
      <PageHeader
        eyebrow="Build"
        title="My agents"
        subtitle="Agents you created (your projects). Open one to chat with it, add documents, configure it or download its code."
        actions={
          <Button variant="primary" onClick={() => navigate('/create')}>
            <Icon name="plus" size={13} /> New agent
          </Button>
        }
      />

      <GettingStarted />

      <div className="ag-row" style={{ gap: 10, flexWrap: 'wrap', marginBottom: 16, alignItems: 'center' }}>
        <div style={{ flex: '1 1 240px', maxWidth: 360 }}>
          <Input aria-label="Search agents" placeholder="Search by name or description" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </div>
        <Segmented label="Status" value={status} onChange={(v) => setParam('status', v, 'all')} options={STATUS_OPTIONS} />
        {frameworks.length > 1 && (
          <Select aria-label="Framework" value={framework} onChange={(e) => setParam('framework', e.target.value)} style={{ width: 'auto' }}>
            <option value="">All frameworks</option>
            {frameworks.map((f) => (
              <option key={f} value={f}>
                {FRAMEWORK_NAMES[f] ?? f}
              </option>
            ))}
          </Select>
        )}
        <Select aria-label="Sort" value={sort} onChange={(e) => setParam('sort', e.target.value, 'updated')} style={{ width: 'auto' }}>
          <option value="updated">Recently updated</option>
          <option value="created">Newest</option>
          <option value="name">Name</option>
        </Select>
        <span style={{ marginLeft: 'auto' }}>
          <Segmented
            label="View"
            value={view}
            onChange={setView}
            options={[
              { id: 'grid', label: <Icon name="grid" size={13} />, title: 'Grid' },
              { id: 'list', label: <Icon name="list" size={13} />, title: 'List' },
            ]}
          />
        </span>
      </div>
      <InlineError error={actionError} />

      {list.loading && !list.data && <Loading />}
      {list.error && <ErrorState error={list.error} onRetry={list.reload} />}
      {list.data && shown.length === 0 && (
        filtered ? (
          <EmptyState
            icon="search"
            title="No agents match"
            action={
              <Button variant="ghost" onClick={() => setParams(new URLSearchParams(), { replace: true })}>
                Clear filters
              </Button>
            }
          >
            Try a different search or filter.
          </EmptyState>
        ) : (
          <EmptyState
            icon="agent"
            title="You haven't created an agent yet."
            action={
              <div className="ag-row" style={{ flexWrap: 'wrap', justifyContent: 'center' }}>
                <Button variant="primary" onClick={() => navigate('/create')}>Create your first agent</Button>
                <Button variant="ghost" onClick={() => navigate('/marketplace')}>Browse templates</Button>
              </div>
            }
          >
            Describe what you want to automate, or start from a ready-made template.
          </EmptyState>
        )
      )}
      {shown.length > 0 && (
        <>
          <div className="ag-small" style={{ marginBottom: 10 }} role="status">
            {filtered ? `${shown.length} of ${list.data?.length ?? 0} agents` : `${shown.length} agent${shown.length === 1 ? '' : 's'}`}
            {(list.data?.length ?? 0) >= LIMIT && ` · showing the ${LIMIT} most recently updated; search to find older ones`}
          </div>
          {view === 'grid' ? (
            <div className="ag-cards">
              {shown.map((agent) => (
                <AgentCard key={agent.id} agent={agent} onDuplicate={() => void duplicate(agent)} onDelete={() => setToDelete(agent)} />
              ))}
            </div>
          ) : (
            <AgentTable agents={shown} onDuplicate={(a) => void duplicate(a)} onDelete={setToDelete} />
          )}
        </>
      )}

      {toDelete && (
        <ConfirmDialog
          title={`Delete ${toDelete.name}?`}
          confirmLabel="Delete forever"
          danger
          onClose={() => setToDelete(null)}
          onConfirm={async () => {
            await agents.remove(toDelete.id);
            list.setData((all) => all?.filter((a) => a.id !== toDelete.id) ?? null);
            void projects.reload();
            toast('Agent deleted');
          }}
        >
          Deletes the agent with all its versions, documents, secrets and runs. This cannot be undone.
        </ConfirmDialog>
      )}
    </Page>
  );
}

function StatusPills({ agent }: { agent: AgentSummary }) {
  const { developer } = usePrefs();
  return (
    <>
      {agent.runnable ? <Pill variant="ok">ready</Pill> : <Pill variant="warn">export only</Pill>}
      {!agent.connection_id && agent.runnable && <Pill variant="warn">no model</Pill>}
      {agent.published && <Pill variant="accent">published</Pill>}
      <Pill>v{agent.version ?? '–'}</Pill>
      {developer && <Pill>{agent.framework}</Pill>}
    </>
  );
}

function RowActions({ agent, onDuplicate, onDelete }: { agent: AgentSummary; onDuplicate: () => void; onDelete: () => void }) {
  return (
    <span className="ag-row" style={{ gap: 4 }}>
      <Button size="sm" variant="ghost" iconOnly aria-label={`Duplicate ${agent.name}`} title="Duplicate" onClick={onDuplicate}>
        <Icon name="copy" size={13} />
      </Button>
      <Button size="sm" variant="ghost" iconOnly aria-label={`Delete ${agent.name}`} title="Delete" onClick={onDelete}>
        <Icon name="trash" size={13} />
      </Button>
    </span>
  );
}

function AgentCard({ agent, onDuplicate, onDelete }: { agent: AgentSummary; onDuplicate: () => void; onDelete: () => void }) {
  return (
    <div className="ag-card" style={{ position: 'relative' }}>
      <Link to={agentHome(agent)} style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1 }}>
        <div className="ag-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <span className="ag-h4" style={{ fontSize: 15 }}>{agent.name}</span>
          <Icon name="chev-r" size={14} stroke={tokens.muted} />
        </div>
        <div className="ag-small" style={{ color: tokens.ink3, minHeight: 34 }}>
          {agent.description ? (agent.description.length > 120 ? `${agent.description.slice(0, 118)}…` : agent.description) : 'No description.'}
        </div>
        <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          <StatusPills agent={agent} />
        </div>
      </Link>
      <div className="ag-row" style={{ justifyContent: 'space-between', borderTop: `1px solid ${tokens.border}`, paddingTop: 10 }}>
        <span className="ag-small">Updated {timeAgo(agent.updated_at)}</span>
        <RowActions agent={agent} onDuplicate={onDuplicate} onDelete={onDelete} />
      </div>
    </div>
  );
}

function AgentTable({ agents: rows, onDuplicate, onDelete }: { agents: AgentSummary[]; onDuplicate: (a: AgentSummary) => void; onDelete: (a: AgentSummary) => void }) {
  return (
    <div className="ag-panel" style={{ overflowX: 'auto' }}>
      <table className="ag-table">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Status</th>
            <th scope="col" className="ag-hide-narrow">Framework</th>
            <th scope="col" className="ag-hide-narrow">Updated</th>
            <th scope="col"><span className="ag-sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((agent) => (
            <tr key={agent.id}>
              <td style={{ minWidth: 180 }}>
                <Link to={agentHome(agent)} style={{ fontWeight: 500, color: tokens.ink }}>
                  {agent.name}
                </Link>
                {agent.description && (
                  <div className="ag-small" style={{ maxWidth: 420, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {agent.description}
                  </div>
                )}
              </td>
              <td>
                <span className="ag-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <StatusPills agent={agent} />
                </span>
              </td>
              <td className="ag-hide-narrow">{FRAMEWORK_NAMES[agent.framework] ?? agent.framework}</td>
              <td className="ag-hide-narrow" style={{ whiteSpace: 'nowrap' }}>{timeAgo(agent.updated_at)}</td>
              <td style={{ textAlign: 'right' }}>
                <RowActions agent={agent} onDuplicate={() => onDuplicate(agent)} onDelete={() => onDelete(agent)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
