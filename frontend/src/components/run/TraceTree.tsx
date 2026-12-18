// The run as a tree: each task, the model turns inside it (Developer mode), and the tool
// calls and approvals inside those. Built only from the run's stored events.

import { useMemo, useState } from 'react';
import type { RunEvent } from '@/api/types';
import { Icon, type IconName } from '@/components/icons/Icon';
import { duration } from '@/lib/format';
import { buildTrace, nodeMillis, withoutModelTurns, type TraceNode, type TraceStatus } from '@/lib/trace';
import './operate.css';

const KIND_ICON: Record<TraceNode['kind'], IconName> = {
  task: 'agent',
  model: 'llm',
  tool: 'tool',
  approval: 'lock',
  notice: 'info',
  error: 'warning',
  result: 'check',
};

const STATUS_TEXT: Record<TraceStatus, string> = {
  running: 'running',
  ok: 'done',
  failed: 'failed',
  denied: 'declined',
  blocked: 'blocked (dry run)',
  waiting: 'waiting for approval',
  info: '',
};

export function TraceTree({
  events,
  developer,
  toolName = (id) => id,
  selectedSeq = null,
  onSelect,
}: {
  events: RunEvent[];
  developer: boolean;
  toolName?: (id: string) => string;
  /** Sequence number of the event shown in the console, highlighted here. */
  selectedSeq?: number | null;
  /** Called with the event sequence number of the node the person picked. */
  onSelect?: (seq: number) => void;
}) {
  const nodes = useMemo(() => {
    const tree = buildTrace(events);
    return developer ? tree : withoutModelTurns(tree);
  }, [events, developer]);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  if (!nodes.length) return <div className="ag-small">No steps recorded yet.</div>;

  const toggle = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const render = (list: TraceNode[]): JSX.Element[] =>
    list.map((node) => {
      const open = !collapsed.has(node.id);
      const ms = nodeMillis(node);
      const label = node.kind === 'tool' ? toolName(node.label) : node.label;
      const status = STATUS_TEXT[node.status];
      return (
        <li key={node.id}>
          <div className="op-node">
            {node.children.length > 0 ? (
              <button
                type="button"
                className="op-node-toggle"
                aria-expanded={open}
                aria-label={`${open ? 'Collapse' : 'Expand'} ${label}`}
                onClick={() => toggle(node.id)}
              >
                <Icon name="chev-d" size={12} />
              </button>
            ) : (
              <span className="op-node-spacer" aria-hidden="true" />
            )}
            <button
              type="button"
              className="op-node-main"
              aria-current={selectedSeq === node.seq ? 'true' : undefined}
              onClick={() => onSelect?.(node.seq)}
              title={onSelect ? 'Show this step in the console' : undefined}
              disabled={!onSelect}
            >
              <Icon name={KIND_ICON[node.kind]} size={13} className={`op-st-${node.status}`} />
              <span className="op-node-label">{label}</span>
              {status && <span className={`op-node-meta op-st-${node.status}`}>{status}</span>}
              {ms !== null && node.kind !== 'notice' && node.kind !== 'result' && node.kind !== 'error' && (
                <span className="op-node-meta" title="From the event timestamps (approximate)">
                  {duration(ms)}
                </span>
              )}
            </button>
          </div>
          {developer && node.detail && node.kind !== 'task' && (
            <div className="op-node-detail">{node.detail.length > 200 ? `${node.detail.slice(0, 200)}…` : node.detail}</div>
          )}
          {node.children.length > 0 && open && <ul>{render(node.children)}</ul>}
        </li>
      );
    });

  return (
    <ul className="op-tree" aria-label="Trace">
      {render(nodes)}
    </ul>
  );
}
