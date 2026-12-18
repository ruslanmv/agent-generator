// Live event console: one timestamped line per meaningful event, as the run happens.
//
// Lines come from the run's events exactly as the server sent them (see lib/trace.ts).
// Approval requests offer Allow / Deny while the run waits; nothing is ever decided for the
// person. Developer mode adds model calls, token usage, arguments, raw output and the raw
// event list.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { RunEvent } from '@/api/types';
import { dateTime } from '@/lib/format';
import { pendingApprovals, str, type EventData } from '@/lib/run-events';
import { consoleLines, firstEventTime, offsetLabel, type ConsoleLine, type LineGroup } from '@/lib/trace';
import { errorMessage } from '@/api/client';
import { tokens } from '@/styles/tokens';
import './operate.css';

type Filter = 'all' | 'steps' | 'tools' | 'problems' | 'model';

const FILTERS: { id: Filter; label: string; developer?: boolean }[] = [
  { id: 'all', label: 'All' },
  { id: 'steps', label: 'Steps' },
  { id: 'tools', label: 'Tools' },
  { id: 'problems', label: 'Problems' },
  { id: 'model', label: 'Model', developer: true },
];

const IN_FILTER: Record<Filter, (group: LineGroup) => boolean> = {
  all: () => true,
  steps: (g) => g === 'steps' || g === 'status',
  tools: (g) => g === 'tools',
  problems: (g) => g === 'problems',
  model: (g) => g === 'model',
};

export function EventConsole({
  events,
  developer,
  toolName,
  canDecide = false,
  onDecide,
  focusSeq = null,
  focusKey = 0,
  connection,
  live = false,
  title = 'Console',
}: {
  events: RunEvent[];
  developer: boolean;
  toolName?: (id: string) => string;
  /** True while the run waits for a decision. */
  canDecide?: boolean;
  onDecide?: (approvalId: string, approved: boolean) => Promise<unknown>;
  /** Scroll to and highlight the line for this event (picked in the trace tree). */
  focusSeq?: number | null;
  /** Changes on every pick, so picking the same step again scrolls to it again. */
  focusKey?: number;
  /** A connection problem to show (the stream reconnects by itself). */
  connection?: Error | null;
  /** The run is still going: show "waiting" instead of "no events". */
  live?: boolean;
  title?: string;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [raw, setRaw] = useState(false);
  const [follow, setFollow] = useState(true);
  const body = useRef<HTMLDivElement>(null);

  const all = useMemo(() => consoleLines(events, toolName), [events, toolName]);
  const lines = all.filter((line) => (developer || !line.developerOnly) && IN_FILTER[filter](line.group));
  const origin = useMemo(() => firstEventTime(events), [events]);
  const pending = useMemo(
    () => new Set(pendingApprovals(events).map((e) => str((e.data as EventData).approval_id))),
    [events],
  );

  // The latest status, approval request or problem, read out by screen readers.
  const announcement = useMemo(() => {
    const last = [...all].reverse().find((l) => l.type === 'status' || l.approvalId || l.group === 'problems');
    return last?.text ?? '';
  }, [all]);

  // Follow new lines while the person is at the bottom; stop when they scroll up.
  useEffect(() => {
    const el = body.current;
    if (el && follow) el.scrollTop = el.scrollHeight;
    // Only new lines (or switching views) scroll; picking a step in the trace does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines.length, raw]);

  useEffect(() => {
    if (focusSeq === null) return;
    if (!all.some((l) => l.seq === focusSeq && IN_FILTER[filter](l.group))) setFilter('all');
    // Wait for the filter change to render the line.
    requestAnimationFrame(() => {
      body.current?.querySelector<HTMLElement>(`[data-seq="${focusSeq}"]`)?.scrollIntoView({ block: 'nearest' });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusSeq, focusKey]);

  const onScroll = () => {
    const el = body.current;
    if (!el) return;
    setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
  };

  return (
    <section className="op-console" aria-label={title}>
      <div className="op-console-bar">
        <span className="op-console-title">{title}</span>
        <span className="op-grow" />
        {!raw && (
          <div className="ag-segmented" role="radiogroup" aria-label="Show events">
            {FILTERS.filter((f) => developer || !f.developer).map((f) => (
              <button key={f.id} type="button" role="radio" aria-checked={filter === f.id} onClick={() => setFilter(f.id)}>
                {f.label}
              </button>
            ))}
          </div>
        )}
        {developer && (
          <button type="button" className="op-console-btn" aria-pressed={raw} onClick={() => setRaw(!raw)}>
            Raw events
          </button>
        )}
        {!follow && !raw && (
          <button
            type="button"
            className="op-console-btn"
            onClick={() => {
              setFollow(true);
              const el = body.current;
              if (el) el.scrollTop = el.scrollHeight;
            }}
          >
            Jump to latest
          </button>
        )}
      </div>
      <div ref={body} className="op-console-body" onScroll={onScroll} tabIndex={0} aria-label={`${title} output`}>
        {connection && (
          <div className="op-console-empty" role="status" style={{ color: tokens.termWarn }}>
            {connection.message}
          </div>
        )}
        {raw ? (
          <pre>{JSON.stringify(events, null, 2)}</pre>
        ) : lines.length === 0 ? (
          <div className="op-console-empty">
            {events.length === 0
              ? live
                ? 'Waiting for the first event…'
                : 'No events recorded.'
              : 'No events in this view.'}
          </div>
        ) : (
          <ol className="op-lines" role="log" aria-live="off" aria-label="Run events">
            {lines.map((line) => (
              <Line
                key={line.seq}
                line={line}
                origin={origin}
                developer={developer}
                focused={focusSeq === line.seq}
                decision={
                  line.approvalId && pending.has(line.approvalId)
                    ? canDecide && onDecide
                      ? { onDecide, approvalId: line.approvalId }
                      : 'waiting'
                    : null
                }
              />
            ))}
          </ol>
        )}
      </div>
      <div className="ag-sr-only" aria-live="polite">
        {announcement}
      </div>
    </section>
  );
}

function Line({
  line,
  origin,
  developer,
  focused,
  decision,
}: {
  line: ConsoleLine;
  origin: number | null;
  developer: boolean;
  focused: boolean;
  decision: { onDecide: (approvalId: string, approved: boolean) => Promise<unknown>; approvalId: string } | 'waiting' | null;
}) {
  const [open, setOpen] = useState(false);
  // Approval arguments are always shown: the person needs them to decide. Other details
  // (tool arguments and results) are open in Developer mode and one click away otherwise.
  const autoShow = developer || line.approvalId !== undefined;
  const [revealed, setRevealed] = useState(false);
  const showDetail = Boolean(line.detail) && (autoShow || revealed);
  const long = (line.detail?.length ?? 0) > 240;
  return (
    <li className={`op-line op-tone-${line.tone}${focused ? ' op-focus' : ''}`} data-seq={line.seq}>
      <span className="op-line-time" title={dateTime(line.at)}>
        {offsetLabel(line.at, origin) || '—'}
      </span>
      <span className="op-line-actor" title={line.actor}>
        {developer ? `#${line.seq} ` : ''}
        {line.actor}
      </span>
      <div className="op-line-text">
        {line.text}
        {line.detail && !autoShow && (
          <button type="button" className="op-line-more" onClick={() => setRevealed(!revealed)} aria-expanded={revealed}>
            {revealed ? 'hide details' : 'details'}
          </button>
        )}
        {showDetail && line.detail && (
          <div className="op-line-detail">
            {open || !long ? line.detail : `${line.detail.slice(0, 240)}…`}
            {long && (
              <button type="button" className="op-line-more" onClick={() => setOpen(!open)} aria-expanded={open}>
                {open ? 'less' : 'more'}
              </button>
            )}
          </div>
        )}
        {decision === 'waiting' && <div className="op-approval">Waiting for a decision.</div>}
        {decision && decision !== 'waiting' && <Decision approvalId={decision.approvalId} onDecide={decision.onDecide} />}
      </div>
    </li>
  );
}

function Decision({
  approvalId,
  onDecide,
}: {
  approvalId: string;
  onDecide: (approvalId: string, approved: boolean) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const decide = async (approved: boolean) => {
    setBusy(approved ? 'allow' : 'deny');
    setError(null);
    try {
      await onDecide(approvalId, approved);
    } catch (err) {
      setError(err);
      setBusy(null);
    }
  };
  return (
    <div className="op-approval">
      <button type="button" className="op-allow" disabled={busy !== null} onClick={() => void decide(true)}>
        {busy === 'allow' ? 'Allowing…' : 'Allow'}
      </button>
      <button type="button" disabled={busy !== null} onClick={() => void decide(false)}>
        {busy === 'deny' ? 'Denying…' : 'Deny'}
      </button>
      {Boolean(error) && (
        <span role="alert" style={{ color: tokens.termErr }}>
          {errorMessage(error)}
        </span>
      )}
    </div>
  );
}
