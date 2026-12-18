// One run: what was asked, each step it took, approvals, the answer, usage and errors.
// Live runs stream; finished runs replay their stored events.

import { useEffect, useMemo } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { runs } from '@/api/endpoints';
import { isTerminal } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Pill } from '@/components/primitives/Pill';
import { DownloadTraceButton } from '@/components/run/DownloadTrace';
import { RunSummary } from '@/components/run/RunSummary';
import { Citations, RunTimeline } from '@/components/run/RunTimeline';
import { TraceTree } from '@/components/run/TraceTree';
import { ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { Markdown } from '@/components/ui/Markdown';
import { Page, PageHeader, Panel, RunStatusPill } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { dateTime } from '@/lib/format';
import { KIND_LABEL } from '@/lib/history-query';
import { usePrefs } from '@/lib/prefs';
import { liveText } from '@/lib/run-events';
import { useCapabilities } from '@/lib/session';
import { toolNamer } from '@/lib/trace';
import { useAction, useAsync } from '@/lib/useAsync';
import { useRunStream } from '@/lib/useRunStream';
import type { RunKind } from '@/api/operate';
import { tokens } from '@/styles/tokens';

const APPROVAL_STATUS: Record<string, string> = {
  pending: 'waiting for a decision',
  approved: 'approved',
  declined: 'declined',
  expired: 'expired',
};

export function RunDetailPage() {
  const { runId = '' } = useParams();
  const run = useAsync(() => runs.get(runId), [runId]);
  const stream = useRunStream(runId);
  const { developer } = usePrefs();
  const { tools: catalog } = useCapabilities();
  const navigate = useNavigate();
  const toast = useToast();
  const toolName = useMemo(() => toolNamer(catalog, null), [catalog]);

  // Refresh the stored run when the stream reports a new status (output, usage, approvals).
  const reload = run.reload;
  useEffect(() => {
    if (stream.status) reload();
  }, [stream.status, reload]);

  const cancel = useAction(async () => {
    run.setData(await runs.cancel(runId));
    toast('Run cancelled');
  });
  const retry = useAction(async () => {
    const next = await runs.retry(runId);
    navigate(`/history/${next.id}`);
  });

  if (run.loading) return <Page><Loading /></Page>;
  if (run.error || !run.data) return <Page><ErrorState error={run.error} onRetry={run.reload} /></Page>;
  const r = run.data;
  const status = stream.status ?? r.status;
  const finished = isTerminal(status);
  const streamingText = finished ? '' : liveText(stream.events);
  const multiTask = new Set(stream.events.filter((e) => e.type === 'task_started').map((e) => (e.data as { task_id?: string }).task_id)).size > 1;
  const kind = KIND_LABEL[r.kind as RunKind] ?? r.kind;

  return (
    <Page width={1180}>
      <PageHeader
        eyebrow={<Link to="/history" style={{ color: tokens.muted }}>History</Link>}
        title={
          <span className="ag-row" style={{ gap: 12, flexWrap: 'wrap' }}>
            {r.agent_name} <RunStatusPill status={status} />
            {r.dry_run && <Pill variant="warn">dry run</Pill>}
          </span>
        }
        subtitle={`${dateTime(r.created_at)} · ${r.kind === 'api' ? 'API call' : kind}${r.version ? ` · version ${r.version}` : ''}`}
        actions={
          <>
            <Link to={`/projects/${r.agent_id}`} className="ag-btn ag-btn-ghost ag-btn-sm">
              Open project
            </Link>
            <Link to={`/run/${r.agent_id}?run=${encodeURIComponent(r.id)}`} className="ag-btn ag-btn-ghost ag-btn-sm">
              <Icon name="terminal" size={12} /> Open in Run console
            </Link>
            <DownloadTraceButton runId={r.id} />
            {!finished && (
              <Button size="sm" variant="ghost" onClick={() => void cancel.run()} disabled={cancel.busy}>
                <Icon name="stop" size={12} /> {cancel.busy ? 'Cancelling…' : 'Cancel'}
              </Button>
            )}
            {finished && r.kind !== 'api' && (
              <Button size="sm" onClick={() => void retry.run()} disabled={retry.busy}>
                <Icon name="refresh" size={12} /> Run again
              </Button>
            )}
          </>
        }
      />
      <InlineError error={cancel.error ?? retry.error} />

      <div className="ag-split ag-split-wide">
        <div className="ag-stack" style={{ gap: 20 }}>
          {r.dry_run && (
            <Notice tone="warn" title="Dry run">
              Tools that change external systems were blocked and nothing was sent. Read-only tools ran normally.
            </Notice>
          )}
          <Panel title="Request">
            <div style={{ fontSize: 14, whiteSpace: 'pre-wrap' }}>{r.input}</div>
          </Panel>

          <Panel title="Steps">
            {stream.events.length === 0 && !stream.error && <Loading padded={false} label={finished ? 'Loading steps…' : 'Waiting for the worker…'} />}
            {stream.done && finished && !stream.events.some((e) => e.type === 'tool_call' || e.type === 'approval_request') && (
              <div className="ag-small">{r.status === 'succeeded' ? 'The agent answered directly, without using a tool.' : 'No tool was used.'}</div>
            )}
            {stream.error && !finished && <div className="ag-small" style={{ marginBottom: 8 }}>{stream.error.message}</div>}
            <RunTimeline
              events={stream.events}
              catalog={catalog}
              developer={developer}
              multiTask={multiTask}
              canDecide={status === 'waiting_for_approval'}
              onDecide={async (approvalId, approved) => {
                await runs.decide(runId, approvalId, approved);
                toast(approved ? 'Approved' : 'Declined');
              }}
            />
            {streamingText && (
              <div className="ag-answer" style={{ marginTop: 12 }}>
                {streamingText}
                <span className="ag-cursor" />
              </div>
            )}
          </Panel>

          {r.status === 'succeeded' && r.output !== null && (
            <Panel title="Answer">
              <Markdown className="ag-answer" text={r.output} />
              {r.citations.length > 0 && <Citations citations={r.citations} />}
            </Panel>
          )}
          {r.status !== 'succeeded' && r.citations.length > 0 && (
            <Panel title="Sources">
              <Citations citations={r.citations} />
            </Panel>
          )}
          {r.error && (
            <Notice tone="err" title={r.status === 'timed_out' ? 'The run took too long' : 'The run failed'}>
              {r.error.message}
              <div className="ag-mono" style={{ fontSize: 11, marginTop: 4 }}>{r.error.code}</div>
            </Notice>
          )}
          {r.approvals.length > 0 && (
            <Panel title="Approvals">
              <ul className="ag-stack" style={{ listStyle: 'none', margin: 0, padding: 0, gap: 10 }}>
                {r.approvals.map((a) => (
                  <li key={a.id} style={{ fontSize: 13 }}>
                    <div className="ag-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <Icon name="lock" size={12} stroke={tokens.warn} />
                      <span>{toolName(a.tool)}</span>
                      <Pill variant={a.status === 'approved' ? 'ok' : a.status === 'pending' ? 'warn' : 'default'}>
                        {APPROVAL_STATUS[a.status] ?? a.status}
                      </Pill>
                      <span className="ag-small">{dateTime(a.created_at)}</span>
                    </div>
                    {a.reason && <div className="ag-small" style={{ marginTop: 2 }}>{a.reason}</div>}
                    {developer && (
                      <pre className="ag-mono" style={{ margin: '4px 0 0', fontSize: 11, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: tokens.muted }}>
                        {JSON.stringify(a.arguments, null, 2)}
                      </pre>
                    )}
                  </li>
                ))}
              </ul>
              {status === 'waiting_for_approval' && (
                <div className="ag-small" style={{ marginTop: 10 }}>Decide in the steps above. Nothing happens unless you allow it.</div>
              )}
            </Panel>
          )}
        </div>

        <div className="ag-stack" style={{ gap: 20 }}>
          <Panel title="Details">
            <RunSummary run={r} status={status} events={stream.events} developer={developer} />
          </Panel>
          <Panel title="Trace">
            <TraceTree events={stream.events} developer={developer} toolName={toolName} />
            <div className="ag-small" style={{ marginTop: 10 }}>
              Step times come from the event timestamps and are approximate.{' '}
              <Link to={`/run/${r.agent_id}?run=${encodeURIComponent(r.id)}`} className="ag-link">
                Open in Run console
              </Link>{' '}
              for the full event console.
            </div>
          </Panel>
        </div>
      </div>
    </Page>
  );
}
