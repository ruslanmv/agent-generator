// One run: what was asked, each step it took, approvals, the answer, usage and errors.
// Live runs stream; finished runs replay their stored events.

import { useEffect } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { runs } from '@/api/endpoints';
import { isTerminal } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Citations, RunTimeline } from '@/components/run/RunTimeline';
import { liveText } from '@/lib/run-events';
import { ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { Markdown } from '@/components/ui/Markdown';
import { KeyValue, Page, PageHeader, Panel, RunStatusPill } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { dateTime, duration } from '@/lib/format';
import { usePrefs } from '@/lib/prefs';
import { useCapabilities } from '@/lib/session';
import { useAction, useAsync } from '@/lib/useAsync';
import { useRunStream } from '@/lib/useRunStream';
import { tokens } from '@/styles/tokens';

export function RunDetailPage() {
  const { runId = '' } = useParams();
  const run = useAsync(() => runs.get(runId), [runId]);
  const stream = useRunStream(runId);
  const { developer } = usePrefs();
  const { tools: catalog } = useCapabilities();
  const navigate = useNavigate();
  const toast = useToast();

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
    navigate(`/activity/${next.id}`);
  });

  if (run.loading) return <Page><Loading /></Page>;
  if (run.error || !run.data) return <Page><ErrorState error={run.error} onRetry={run.reload} /></Page>;
  const r = run.data;
  const status = stream.status ?? r.status;
  const finished = isTerminal(status);
  const streamingText = finished ? '' : liveText(stream.events);
  const multiTask = new Set(stream.events.filter((e) => e.type === 'task_started').map((e) => (e.data as { task_id?: string }).task_id)).size > 1;

  return (
    <Page width={980}>
      <PageHeader
        eyebrow={<Link to="/activity" style={{ color: tokens.muted }}>Activity</Link>}
        title={
          <span className="ag-row" style={{ gap: 12, flexWrap: 'wrap' }}>
            {r.agent_name} <RunStatusPill status={status} />
          </span>
        }
        subtitle={`${dateTime(r.created_at)} · ${r.kind === 'api' ? 'API call' : r.kind === 'chat' ? 'Chat' : 'Run'}${r.version ? ` · version ${r.version}` : ''}`}
        actions={
          <>
            <Button size="sm" variant="ghost" onClick={() => navigate(`/agents/${r.agent_id}`)}>
              Open agent
            </Button>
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

      <div className="ag-split">
        <div className="ag-stack" style={{ gap: 20 }}>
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
          {r.error && (
            <Notice tone="err" title={r.status === 'timed_out' ? 'The run took too long' : 'The run failed'}>
              {r.error.message}
              {developer && <div className="ag-mono" style={{ fontSize: 11, marginTop: 4 }}>{r.error.code}</div>}
            </Notice>
          )}
        </div>

        <Panel title="Details">
          <KeyValue
            rows={[
              ['Status', <RunStatusPill key="s" status={status} />],
              ['Started', dateTime(r.started_at)],
              ['Finished', dateTime(r.finished_at)],
              ['Duration', duration(r.duration_ms)],
              ['Model', r.model ?? '—'],
              ['Tool calls', String(r.tool_calls)],
              [
                'Tokens',
                r.usage?.total_tokens != null
                  ? `${r.usage.total_tokens} (${r.usage.prompt_tokens ?? 0} in · ${r.usage.completion_tokens ?? 0} out)${r.usage.measured === false ? ' · estimated' : ''}`
                  : '—',
              ],
              ...(r.usage?.model_calls != null ? ([['Model calls', String(r.usage.model_calls)]] as [string, string][]) : []),
              ...(r.retry_of ? ([['Retry of', <Link key="r" to={`/activity/${r.retry_of}`} style={{ color: tokens.accent }}>earlier run</Link>]] as [string, JSX.Element][]) : []),
              ...(developer ? ([['Run id', <span key="i" className="ag-mono" style={{ fontSize: 11 }}>{r.id}</span>]] as [string, JSX.Element][]) : []),
            ]}
          />
        </Panel>
      </div>
    </Page>
  );
}
