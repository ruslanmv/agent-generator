// My Agents: every agent the user owns, with search, duplicate and delete.

import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import type { AgentSummary } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { ConfirmDialog } from '@/components/ui/Dialog';
import { EmptyState, ErrorState, InlineError, Loading } from '@/components/ui/feedback';
import { Page, PageHeader } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { timeAgo } from '@/lib/format';
import { usePrefs } from '@/lib/prefs';
import { useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';

export function AgentsPage() {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const list = useAsync(() => agents.list(debounced || undefined), [debounced]);
  const navigate = useNavigate();
  const toast = useToast();
  const [toDelete, setToDelete] = useState<AgentSummary | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);

  const duplicate = async (agent: AgentSummary) => {
    setActionError(null);
    try {
      const copy = await agents.duplicate(agent.id);
      toast(`Created ${copy.name}`);
      navigate(`/agents/${copy.id}`);
    } catch (err) {
      setActionError(err);
    }
  };

  return (
    <Page>
      <PageHeader
        title="My Agents"
        subtitle="Agents you created. Open one to chat with it, add documents, or publish it."
        actions={
          <Button variant="primary" onClick={() => navigate('/create')}>
            <Icon name="plus" size={13} /> New agent
          </Button>
        }
      />
      <div style={{ marginBottom: 16, maxWidth: 360 }}>
        <Input aria-label="Search agents" placeholder="Search by name or description" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <InlineError error={actionError} />

      {list.loading && <Loading />}
      {list.error && <ErrorState error={list.error} onRetry={list.reload} />}
      {list.data && list.data.length === 0 && (
        debounced ? (
          <EmptyState icon="search" title="No agents match">Try a different search.</EmptyState>
        ) : (
          <EmptyState
            icon="agent"
            title="No agents yet"
            action={
              <div className="ag-row">
                <Button variant="primary" onClick={() => navigate('/create')}>Create an agent</Button>
                <Button variant="ghost" onClick={() => navigate('/templates')}>Browse templates</Button>
              </div>
            }
          >
            Describe what you want to automate, or start from a ready-made template.
          </EmptyState>
        )
      )}
      {list.data && list.data.length > 0 && (
        <div className="ag-cards">
          {list.data.map((agent) => (
            <AgentCard key={agent.id} agent={agent} onDuplicate={() => void duplicate(agent)} onDelete={() => setToDelete(agent)} />
          ))}
        </div>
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
            toast('Agent deleted');
          }}
        >
          Deletes the agent with all its versions, documents, secrets and runs. This cannot be undone.
        </ConfirmDialog>
      )}
    </Page>
  );
}

function AgentCard({ agent, onDuplicate, onDelete }: { agent: AgentSummary; onDuplicate: () => void; onDelete: () => void }) {
  const { developer } = usePrefs();
  return (
    <div className="ag-card" style={{ position: 'relative' }}>
      <Link to={`/agents/${agent.id}`} style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1 }}>
        <div className="ag-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <span className="ag-h4" style={{ fontSize: 15 }}>{agent.name}</span>
          <Icon name="chev-r" size={14} stroke={tokens.muted} />
        </div>
        <div className="ag-small" style={{ color: tokens.ink3, minHeight: 34 }}>
          {agent.description ? (agent.description.length > 120 ? `${agent.description.slice(0, 118)}…` : agent.description) : 'No description.'}
        </div>
        <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {agent.runnable ? <Pill variant="ok">ready</Pill> : <Pill variant="warn">export only</Pill>}
          {!agent.connection_id && agent.runnable && <Pill variant="warn">no model</Pill>}
          {agent.published && <Pill variant="accent">published</Pill>}
          <Pill>v{agent.version ?? '–'}</Pill>
          {developer && <Pill>{agent.framework}</Pill>}
        </div>
      </Link>
      <div className="ag-row" style={{ justifyContent: 'space-between', borderTop: `1px solid ${tokens.border}`, paddingTop: 10 }}>
        <span className="ag-small">Updated {timeAgo(agent.updated_at)}</span>
        <span className="ag-row" style={{ gap: 4 }}>
          <Button size="sm" variant="ghost" iconOnly aria-label={`Duplicate ${agent.name}`} title="Duplicate" onClick={onDuplicate}>
            <Icon name="copy" size={13} />
          </Button>
          <Button size="sm" variant="ghost" iconOnly aria-label={`Delete ${agent.name}`} title="Delete" onClick={onDelete}>
            <Icon name="trash" size={13} />
          </Button>
        </span>
      </div>
    </div>
  );
}
