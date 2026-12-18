// The facts of one run: status, version, model, timing, measured tokens and tool calls.
// Everything comes from the run record and its events; usage the provider did not report is
// shown as "not measured", never estimated.

import { Link } from 'react-router-dom';
import type { Run, RunEvent, RunStatus } from '@/api/types';
import { Pill } from '@/components/primitives/Pill';
import { KeyValue, RunStatusPill } from '@/components/ui/layout';
import { dateTime, duration } from '@/lib/format';
import { latestUsage, OUTCOME_LABEL, tokensLabel, toolUses } from '@/lib/trace';
import { tokens } from '@/styles/tokens';
import { KIND_LABEL } from '@/lib/history-query';
import type { RunKind } from '@/api/operate';
import './operate.css';

export function RunSummary({
  run,
  status,
  events,
  developer,
}: {
  run: Run;
  /** The live status, when it is ahead of the loaded run record. */
  status?: RunStatus | null;
  events: RunEvent[];
  developer: boolean;
}) {
  const current = status ?? run.status;
  const usage = run.usage ?? latestUsage(events);
  const tokensText = tokensLabel({ usage });
  const uses = toolUses(events);
  const unusual = uses.filter((u) => u.outcome !== 'ok');
  const toolsText = uses.length
    ? `${uses.length}${unusual.length ? ` (${summarise(unusual.map((u) => u.outcome))})` : ''}`
    : events.length
      ? 'none'
      : String(run.tool_calls);
  const cited = run.citations.filter((c) => c.cited !== false).length;

  const rows: [string, JSX.Element | string][] = [
    ['Status', <RunStatusPill key="s" status={current} />],
    [
      'Version',
      <span key="v" className="ag-row" style={{ gap: 6 }}>
        {run.version != null ? `v${run.version}` : '—'}
        {run.dry_run && <Pill variant="warn">dry run</Pill>}
      </span>,
    ],
    ['Type', KIND_LABEL[run.kind as RunKind] ?? run.kind],
    ['Model', run.model ?? '—'],
    ['Started', dateTime(run.started_at ?? run.created_at)],
    ['Duration', run.duration_ms != null ? duration(run.duration_ms) : run.finished_at ? '—' : 'still running'],
    ['Tokens', <span key="t" className={tokensText === 'not measured' ? 'op-unmeasured' : undefined}>{tokensText}</span>],
    ['Model calls', usage?.model_calls != null ? String(usage.model_calls) : <span key="m" className="op-unmeasured">not measured</span>],
    ['Tool calls', toolsText],
    ['Sources cited', String(cited)],
  ];
  if (run.retry_of) {
    rows.push([
      'Retry of',
      <Link key="r" to={`/history/${run.retry_of}`} style={{ color: tokens.accent }}>
        earlier run
      </Link>,
    ]);
  }
  if (developer) {
    rows.push(['Run id', <span key="i" className="ag-mono" style={{ fontSize: 11 }}>{run.id}</span>]);
    if (run.conversation_id) rows.push(['Conversation', <span key="c" className="ag-mono" style={{ fontSize: 11 }}>{run.conversation_id}</span>]);
  }
  return <KeyValue rows={rows} />;
}

function summarise(outcomes: string[]): string {
  const counts = new Map<string, number>();
  for (const o of outcomes) counts.set(o, (counts.get(o) ?? 0) + 1);
  return [...counts.entries()].map(([o, n]) => `${n} ${OUTCOME_LABEL[o] ?? o}`).join(', ');
}
