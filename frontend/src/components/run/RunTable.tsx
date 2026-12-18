// A table of runs for History: status, agent, version, input, timing, measured tokens and
// tool calls. The input links to the run's details. On phones the agent's name moves under
// the input, so the link to the run stays on screen without scrolling the table sideways.

import { Link } from 'react-router-dom';
import type { RunKind } from '@/api/operate';
import type { Run } from '@/api/types';
import { Pill } from '@/components/primitives/Pill';
import { RunStatusPill } from '@/components/ui/layout';
import { dateTime, duration, timeAgo } from '@/lib/format';
import { KIND_LABEL } from '@/lib/history-query';
import { tokens } from '@/styles/tokens';
import './operate.css';

function tokensCell(run: Run) {
  const usage = run.usage;
  if (!usage || usage.measured === false || usage.total_tokens == null) return <span className="op-unmeasured">not measured</span>;
  return usage.total_tokens.toLocaleString();
}

export function RunTable({ runs, showAgent = true }: { runs: Run[]; showAgent?: boolean }) {
  return (
    <div className="op-table-wrap">
      <table className="ag-table op-table">
        <thead>
          <tr>
            <th scope="col">Status</th>
            {showAgent && <th scope="col" className="op-col-agent">Agent</th>}
            <th scope="col" className="op-col-opt">Version</th>
            <th scope="col">Input</th>
            <th scope="col" className="op-col-opt">Type</th>
            <th scope="col">Started</th>
            <th scope="col" className="op-num op-col-opt">Duration</th>
            <th scope="col" className="op-num op-col-opt">Tokens</th>
            <th scope="col" className="op-num op-col-opt">Tool calls</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.id}>
              <td className="op-nowrap">
                <RunStatusPill status={run.status} />
              </td>
              {showAgent && (
                <td className="op-nowrap op-col-agent">
                  <Link to={`/projects/${run.agent_id}`} style={{ color: tokens.ink }}>
                    {run.agent_name}
                  </Link>
                </td>
              )}
              <td className="op-col-opt op-nowrap ag-mono" style={{ fontSize: 12 }}>
                {run.version != null ? `v${run.version}` : '—'}
              </td>
              <td className="op-input">
                <Link to={`/history/${run.id}`} title={run.input}>
                  {run.input}
                </Link>
                {showAgent && <span className="op-input-agent">{run.agent_name}</span>}
              </td>
              <td className="op-col-opt op-nowrap">
                <span className="ag-row" style={{ gap: 6 }}>
                  {KIND_LABEL[run.kind as RunKind] ?? run.kind}
                  {run.dry_run && <Pill variant="warn">dry run</Pill>}
                </span>
              </td>
              <td className="op-nowrap" title={dateTime(run.created_at)}>
                {timeAgo(run.created_at)}
              </td>
              <td className="op-num op-col-opt">{duration(run.duration_ms)}</td>
              <td className="op-num op-col-opt">{tokensCell(run)}</td>
              <td className="op-num op-col-opt">{run.tool_calls}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
