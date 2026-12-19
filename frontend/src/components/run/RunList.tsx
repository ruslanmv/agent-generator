// A list of runs (all agents, or one), with status, timing and — in Developer mode — tokens.

import { useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { runs } from '@/api/endpoints';
import type { Run, RunStatus } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Toggle } from '@/components/primitives/Toggle';
import { EmptyState, ErrorState, Loading } from '@/components/ui/feedback';
import { Select } from '@/components/ui/forms';
import { RunStatusPill } from '@/components/ui/layout';
import { duration, RUN_STATUS_LABEL, timeAgo } from '@/lib/format';
import { usePrefs } from '@/lib/prefs';
import { useAsync } from '@/lib/useAsync';
import { destination, destinationPath } from '@/lib/navigation';
import { tokens } from '@/styles/tokens';

const PAGE = 50;
const KIND_LABEL: Record<string, string> = { chat: 'Chat', run: 'Run', api: 'API' };

export function RunList({ agentId, showAgent = true }: { agentId?: string; showAgent?: boolean }) {
  const { developer } = usePrefs();
  const [status, setStatus] = useState<RunStatus | ''>('');
  const [active, setActive] = useState(false);
  const [extra, setExtra] = useState<Run[]>([]);
  const [more, setMore] = useState<{ busy: boolean; done: boolean }>({ busy: false, done: false });
  const list = useAsync(async () => {
    setExtra([]);
    setMore({ busy: false, done: false });
    return runs.list({ agentId, status: status || undefined, active, limit: PAGE });
  }, [agentId, status, active]);

  const all = [...(list.data ?? []), ...extra];

  const loadMore = async () => {
    setMore({ busy: true, done: false });
    try {
      const next = await runs.list({ agentId, status: status || undefined, active, limit: PAGE, offset: all.length });
      setExtra((e) => [...e, ...next]);
      setMore({ busy: false, done: next.length < PAGE });
    } catch {
      setMore({ busy: false, done: false });
    }
  };

  return (
    <div className="ag-stack">
      <div className="ag-row" style={{ flexWrap: 'wrap', gap: 14 }}>
        <Select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value as RunStatus | '')} style={{ width: 200 }}>
          <option value="">All statuses</option>
          {Object.entries(RUN_STATUS_LABEL)
            .filter(([key]) => key !== 'pending')
            .map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
        </Select>
        <label className="ag-row" style={{ fontSize: 13, color: tokens.ink3, cursor: 'pointer' }}>
          <Toggle checked={active} onChange={setActive} label="Only active runs" /> Only active
        </label>
        <Button size="sm" variant="ghost" onClick={list.reload} disabled={list.refreshing}>
          Refresh
        </Button>
      </div>

      {list.loading && <Loading />}
      {list.error && <ErrorState error={list.error} onRetry={list.reload} />}
      {list.data && all.length === 0 && (
        <EmptyState
          icon="activity"
          title={status || active ? 'No runs match' : 'Your agent runs will appear here.'}
          action={
            status || active ? undefined : (
              <Link to={agentId ? destinationPath(destination('run'), agentId) : '/run'} className="ag-btn ag-btn-primary ag-btn-sm">
                <Icon name="play" size={13} /> {agentId ? 'Run this agent' : 'Run an agent'}
              </Link>
            )
          }
        >
          {status || active ? 'Try another filter.' : 'Runs appear here when you chat with an agent, run or test it, or call a published one.'}
        </EmptyState>
      )}
      {all.length > 0 && (
        <div style={{ border: `1px solid ${tokens.border}`, overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ textAlign: 'left', background: tokens.surface }}>
                <Th>Status</Th>
                {showAgent && <Th>Agent</Th>}
                <Th>Input</Th>
                <Th>Type</Th>
                <Th>Started</Th>
                <Th>Duration</Th>
                {developer && <Th>Tokens</Th>}
              </tr>
            </thead>
            <tbody>
              {all.map((run) => (
                <tr key={run.id} className="ag-list-row">
                  <Td><Link to={`/history/${run.id}`}><RunStatusPill status={run.status} /></Link></Td>
                  {showAgent && (
                    <Td>
                      <Link to={`/projects/${run.agent_id}`} style={{ color: tokens.ink }}>{run.agent_name}</Link>
                    </Td>
                  )}
                  <Td style={{ maxWidth: 360 }}>
                    <Link to={`/history/${run.id}`} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: tokens.ink2 }}>
                      {run.input}
                    </Link>
                  </Td>
                  <Td>{KIND_LABEL[run.kind] ?? run.kind}</Td>
                  <Td>{timeAgo(run.created_at)}</Td>
                  <Td>{duration(run.duration_ms)}</Td>
                  {developer && <Td className="ag-num">{run.usage?.total_tokens ?? '—'}</Td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.data && list.data.length >= PAGE && !more.done && (
        <div>
          <Button size="sm" variant="ghost" onClick={() => void loadMore()} disabled={more.busy}>
            {more.busy ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}
    </div>
  );
}

function Th({ children }: { children: ReactNode }) {
  return <th style={{ padding: '8px 12px', fontWeight: 500, color: tokens.ink3, fontSize: 12, whiteSpace: 'nowrap' }}>{children}</th>;
}

function Td({ children, style, className }: { children: ReactNode; style?: CSSProperties; className?: string }) {
  return <td className={className} style={{ padding: '9px 12px', borderTop: `1px solid ${tokens.border}`, verticalAlign: 'middle', ...style }}>{children}</td>;
}
