// Run console for one project (UX-11).
//
// Left: the specification's tasks with live status, and the agent's recent runs. Centre:
// the input composer (a single run, or a conversation), the answer and the live event
// console. Right: the run summary and its trace tree. Everything shown comes from the
// server: the run record and its events, streamed live and resumed after a dropped
// connection. The selected run is in the address (?run=<id>), so it survives a reload.

import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { isApiError } from '@/api/client';
import { runs } from '@/api/endpoints';
import { operate } from '@/api/operate';
import { isTerminal, type Agent, type ConversationDetail, type Run, type RunStatus } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Pill } from '@/components/primitives/Pill';
import { Toggle } from '@/components/primitives/Toggle';
import { DownloadTraceButton } from '@/components/run/DownloadTrace';
import { EventConsole } from '@/components/run/EventConsole';
import { RunSummary } from '@/components/run/RunSummary';
import { Citations } from '@/components/run/RunTimeline';
import { TraceTree } from '@/components/run/TraceTree';
import { NotRunnable, ProjectScope } from '@/components/shell/ProjectScope';
import { ErrorState, InlineError, Loading, Notice, Spinner } from '@/components/ui/feedback';
import { Segmented, Select, Textarea } from '@/components/ui/forms';
import { Markdown } from '@/components/ui/Markdown';
import { Page, Panel, RunStatusPill } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { timeAgo } from '@/lib/format';
import { usePrefs } from '@/lib/prefs';
import { errorOf, liveText } from '@/lib/run-events';
import { useCapabilities } from '@/lib/session';
import { displayKey, hasMod } from '@/lib/shortcuts';
import { taskStates, toolNamer, writingTools, type StepStatus } from '@/lib/trace';
import { useAction, useAsync, type AsyncState } from '@/lib/useAsync';
import { useRunStream } from '@/lib/useRunStream';
import { tokens } from '@/styles/tokens';
import './run.css';

const RECENT = 20;

type Mode = 'single' | 'conversation';

export function RunPage() {
  return (
    <ProjectScope section="run" fullBleed>
      {({ agent, reload }) =>
        agent.runnable ? (
          <RunConsole key={agent.id} agent={agent} reload={reload} />
        ) : (
          <Page width={720}>
            <NotRunnable agent={agent} what="Running" />
          </Page>
        )
      }
    </ProjectScope>
  );
}

function RunConsole({ agent, reload }: { agent: Agent; reload: () => void }) {
  const { developer } = usePrefs();
  const caps = useCapabilities();
  const toast = useToast();
  const spec = agent.current_version?.spec ?? null;
  const toolName = useMemo(() => toolNamer(caps.tools, spec), [caps.tools, spec]);
  const writers = useMemo(() => writingTools(caps.tools, spec), [caps.tools, spec]);

  const [params, setParams] = useSearchParams();
  const runId = params.get('run');
  const selectRun = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set('run', id);
    else next.delete('run');
    setParams(next);
  };

  const recent = useAsync(() => operate.listRuns({ agentId: agent.id, limit: RECENT }), [agent.id]);
  const selected = useAsync<Run | null>(() => (runId ? runs.get(runId) : Promise.resolve(null)), [runId]);
  const stream = useRunStream(runId);
  const [focus, setFocus] = useState<{ seq: number; key: number } | null>(null);
  useEffect(() => setFocus(null), [runId]);

  // Keep the run record (output, usage, approvals) and the recent list in step with the stream.
  const reloadSelected = selected.reload;
  const reloadRecent = recent.reload;
  useEffect(() => {
    if (stream.status) reloadSelected();
  }, [stream.status, reloadSelected]);
  useEffect(() => {
    if (stream.done) reloadRecent();
  }, [stream.done, reloadRecent]);

  const run = selected.data && selected.data.id === runId ? selected.data : null;
  const status: RunStatus | null = stream.status ?? run?.status ?? null;
  const live = status !== null && !isTerminal(status);
  const states = useMemo(() => taskStates(stream.events, status), [stream.events, status]);

  // ── composer ──
  const [mode, setMode] = useState<Mode>('single');
  const [input, setInput] = useState('');
  const [dryRun, setDryRun] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const conversation = useAsync(
    () => (conversationId ? runs.conversation(agent.id, conversationId) : Promise.resolve(null)),
    [agent.id, conversationId],
  );
  const reloadConversation = conversation.reload;
  useEffect(() => {
    if (stream.done && conversationId) reloadConversation();
  }, [stream.done, conversationId, reloadConversation]);

  const conversationBusy = mode === 'conversation' && Boolean(conversation.data?.runs.some((t) => !isTerminal(t.status)));
  const blocked = !caps.execution_enabled
    ? 'Running agents is turned off on this server.'
    : !agent.connection_id
      ? 'connection'
      : agent.version == null
        ? 'This project has no saved version to run yet.'
        : null;

  const start = useAction(async () => {
    const text = input.trim();
    if (!text) return;
    const next =
      mode === 'conversation'
        ? await operate.chat(agent.id, text, conversationId, agent.version)
        : await operate.startRun(agent.id, text, {
            expected_version: agent.version,
            dry_run: writers.length > 0 && dryRun,
          });
    setInput('');
    if (mode === 'conversation') {
      if (next.conversation_id && next.conversation_id !== conversationId) setConversationId(next.conversation_id);
      else reloadConversation();
    }
    selectRun(next.id);
    reloadRecent();
  });
  const versionMismatch = isApiError(start.error) && start.error.code === 'version_mismatch';

  const submit = () => {
    if (!input.trim() || start.busy || blocked || conversationBusy) return;
    void start.run();
  };

  const cancel = useAction(async () => {
    if (!runId) return;
    selected.setData(await runs.cancel(runId));
    toast('Run cancelled');
  });
  const retry = useAction(async () => {
    if (!runId) return;
    const next = await runs.retry(runId);
    selectRun(next.id);
    reloadRecent();
  });

  const decide = async (approvalId: string, approved: boolean) => {
    if (!runId) return;
    await runs.decide(runId, approvalId, approved);
    toast(approved ? 'Allowed' : 'Denied');
  };

  const continueConversation = (id: string) => {
    setMode('conversation');
    setConversationId(id);
  };

  const otherProject = run && run.agent_id !== agent.id ? run : null;
  const text = live ? liveText(stream.events) : '';
  const failure = run?.error ?? (status && ['failed', 'timed_out'].includes(status) ? errorOf(stream.events) : null);

  return (
    <div className="rc">
      {/* ── left rail ── */}
      <aside className="rc-rail" aria-label="Tasks and recent runs">
        <section>
          <h2 className="rc-h">Tasks</h2>
          <TaskList agent={agent} states={states} hasRun={Boolean(runId)} />
        </section>
        <section className="rc-recent">
          <div className="ag-row" style={{ justifyContent: 'space-between' }}>
            <h2 className="rc-h">Recent runs</h2>
            <Link to={`/history?agent=${encodeURIComponent(agent.id)}`} className="ag-link ag-small">
              All in History
            </Link>
          </div>
          {recent.loading && <Loading padded={false} label="Loading runs…" />}
          {recent.error && <InlineError error={recent.error} />}
          {recent.data?.length === 0 && <div className="ag-small">No runs yet. Start one with the composer.</div>}
          {recent.data && recent.data.length > 0 && (
            <>
              <ul className="rc-runs rc-wide">
                {recent.data.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      className="rc-run"
                      aria-current={r.id === runId ? 'true' : undefined}
                      onClick={() => selectRun(r.id)}
                    >
                      <span className="rc-run-input">{r.input}</span>
                      <span className="rc-run-meta">
                        <RunStatusPill status={r.id === runId && status ? status : r.status} />
                        <span>{timeAgo(r.created_at)}</span>
                        {r.kind === 'chat' && <span>chat</span>}
                        {r.dry_run && <span>dry run</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="rc-narrow">
                <label className="ag-sr-only" htmlFor="rc-recent-select">
                  Recent runs
                </label>
                <Select id="rc-recent-select" value={runId ?? ''} onChange={(e) => selectRun(e.target.value || null)}>
                  <option value="">Choose a recent run…</option>
                  {recent.data.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.input.slice(0, 60)} · {r.status}
                    </option>
                  ))}
                </Select>
              </div>
            </>
          )}
        </section>
      </aside>

      {/* ── centre ── */}
      <section className="rc-main" aria-label="Run">
        <h1 className="ag-sr-only">Run console · {agent.name}</h1>
        <form
          className="rc-composer"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="rc-composer-top">
            <Segmented<Mode>
              label="Run mode"
              value={mode}
              onChange={setMode}
              options={[
                { id: 'single', label: 'Single run', title: 'Each input is a new, independent run' },
                { id: 'conversation', label: 'Conversation', title: 'Each input continues the conversation' },
              ]}
            />
            {mode === 'conversation' && conversationId && (
              <Button size="sm" variant="quiet" onClick={() => setConversationId(null)}>
                <Icon name="plus" size={12} /> New conversation
              </Button>
            )}
            <span className="rc-grow" />
            <span className="ag-small">Runs version {agent.version != null ? `v${agent.version}` : '—'}</span>
          </div>

          {blocked === 'connection' ? (
            <Notice tone="warn" title="Choose a model connection first">
              This project has no model connection, so it cannot run.{' '}
              <Link to={`/projects/${agent.id}/settings`} className="ag-link">
                Open Settings
              </Link>
            </Notice>
          ) : (
            blocked && <Notice tone="warn">{blocked}</Notice>
          )}

          {mode === 'conversation' && conversationId && <Transcript conversation={conversation} selectedId={runId} onSelect={selectRun} />}

          <label htmlFor="rc-input" className="ag-sr-only">
            Input
          </label>
          <Textarea
            id="rc-input"
            rows={3}
            value={input}
            maxLength={caps.limits.max_input_chars}
            disabled={Boolean(blocked)}
            placeholder={
              mode === 'conversation'
                ? conversationId
                  ? 'Continue the conversation…'
                  : 'Start a conversation…'
                : 'What should the agent do?'
            }
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && hasMod(e.nativeEvent)) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="rc-composer-bottom">
            {writers.length > 0 && (
              <label className="ag-row rc-dry" title={mode === 'conversation' ? 'Dry run is available for single runs' : undefined}>
                <Toggle
                  checked={mode === 'single' && dryRun}
                  onChange={setDryRun}
                  disabled={mode === 'conversation'}
                  label="Dry run"
                />
                <span>
                  Dry run
                  <span className="ag-small"> — block {writers.map(toolName).join(', ')}; nothing is sent</span>
                </span>
              </label>
            )}
            <span className="rc-grow" />
            <span className="ag-small rc-hint">
              {displayKey('Mod')}+{displayKey('Enter')} to run
            </span>
            <Button type="submit" variant="primary" disabled={!input.trim() || start.busy || Boolean(blocked) || conversationBusy}>
              {start.busy ? <Spinner /> : <Icon name="play" size={13} />} {mode === 'conversation' ? 'Send' : 'Run'}
            </Button>
          </div>
          {conversationBusy && <div className="ag-small">The conversation is waiting for the current reply.</div>}
          {versionMismatch ? (
            <Notice
              tone="warn"
              title="The project changed"
              action={
                <Button size="sm" variant="ghost" onClick={() => { start.clearError(); reload(); }}>
                  Reload project
                </Button>
              }
            >
              {start.error?.message} Nothing was started. Reload to run the current version.
            </Notice>
          ) : (
            <ApiProblem error={start.error} />
          )}
        </form>

        {!runId && (
          <div className="rc-empty">
            <Icon name="terminal" size={20} stroke={tokens.muted} />
            <div>
              Start a run, or pick one from <strong>Recent runs</strong> to inspect its events and trace.
            </div>
          </div>
        )}

        {runId && selected.loading && <Loading label="Loading run…" />}
        {runId && selected.error && <ErrorState error={selected.error} onRetry={selected.reload} title="Couldn't load this run" />}
        {otherProject && (
          <Notice tone="info" title="This run belongs to another project">
            <Link to={`/run/${otherProject.agent_id}?run=${encodeURIComponent(otherProject.id)}`} className="ag-link">
              Open it in {otherProject.agent_name}&apos;s Run console
            </Link>
          </Notice>
        )}

        {run && !otherProject && status && (
          <>
            <div className="rc-run-head">
              <div style={{ minWidth: 0, flex: '1 1 16rem' }}>
                <div className="ag-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <RunStatusPill status={status} />
                  {run.version != null && <Pill mono>v{run.version}</Pill>}
                  {run.dry_run && <Pill variant="warn">dry run</Pill>}
                  {run.kind === 'chat' && <Pill>conversation</Pill>}
                </div>
                <div className="rc-run-title" title={run.input}>
                  {run.input}
                </div>
              </div>
              <div className="ag-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                {live && (
                  <Button size="sm" variant="ghost" onClick={() => void cancel.run()} disabled={cancel.busy}>
                    <Icon name="stop" size={12} /> {cancel.busy ? 'Cancelling…' : 'Cancel'}
                  </Button>
                )}
                {!live && run.kind !== 'api' && (
                  <Button size="sm" variant="ghost" onClick={() => void retry.run()} disabled={retry.busy}>
                    <Icon name="refresh" size={12} /> {retry.busy ? 'Starting…' : 'Retry'}
                  </Button>
                )}
                {run.conversation_id && !(mode === 'conversation' && conversationId === run.conversation_id) && (
                  <Button size="sm" variant="ghost" onClick={() => continueConversation(run.conversation_id as string)}>
                    <Icon name="chat" size={12} /> Continue conversation
                  </Button>
                )}
                <DownloadTraceButton runId={run.id} />
                <Link to={`/history/${run.id}`} className="ag-btn ag-btn-quiet ag-btn-sm">
                  Open in History
                </Link>
              </div>
            </div>
            <ApiProblem error={cancel.error ?? retry.error} />

            {status === 'waiting_for_approval' && (
              <Notice tone="warn" title="Waiting for your approval">
                The agent wants to use a tool that needs a person&apos;s decision. Use Allow or Deny in the console. Nothing
                happens unless you allow it.
              </Notice>
            )}

            {text && (
              <div className="rc-answer ag-answer" aria-busy="true">
                {text}
                <span className="ag-cursor" />
              </div>
            )}
            {status === 'succeeded' && run.status === 'succeeded' && run.output !== null && (
              <Panel title="Answer">
                <Markdown className="ag-answer" text={run.output} />
                <Citations citations={run.citations} />
              </Panel>
            )}
            {failure && !live && (
              <Notice tone="err" title={status === 'timed_out' ? 'The run took too long' : 'The run failed'}>
                {failure.message}
                <div className="ag-mono" style={{ fontSize: 11, marginTop: 4 }}>
                  {failure.code}
                </div>
              </Notice>
            )}

            <EventConsole
              events={stream.events}
              developer={developer}
              toolName={toolName}
              canDecide={status === 'waiting_for_approval'}
              onDecide={decide}
              focusSeq={focus?.seq ?? null}
              focusKey={focus?.key ?? 0}
              connection={stream.error}
              live={live}
            />
          </>
        )}
      </section>

      {/* ── right ── */}
      <aside className="rc-side" aria-label="Run summary and trace">
        {run && !otherProject ? (
          <>
            <Panel title="Summary">
              <RunSummary run={run} status={status} events={stream.events} developer={developer} />
            </Panel>
            <Panel title="Trace">
              <TraceTree
                events={stream.events}
                developer={developer}
                toolName={toolName}
                selectedSeq={focus?.seq ?? null}
                onSelect={(seq) => setFocus((f) => ({ seq, key: (f?.key ?? 0) + 1 }))}
              />
              <div className="ag-small" style={{ marginTop: 10 }}>
                Pick a step to find it in the console. Step times come from event timestamps and are approximate.
              </div>
            </Panel>
          </>
        ) : (
          <div className="ag-small rc-side-empty">The summary and trace of the selected run appear here.</div>
        )}
      </aside>
    </div>
  );
}

/** An API error with its code and request id, so it can be reported. */
function ApiProblem({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div>
      <InlineError error={error} />
      {isApiError(error) && error.requestId && (
        <div className="ag-small ag-mono" style={{ marginTop: 2 }}>
          request id {error.requestId}
        </div>
      )}
    </div>
  );
}

const DOT: Record<StepStatus, string> = {
  pending: 'not started',
  running: 'running',
  waiting: 'waiting for approval',
  done: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
};

function TaskList({ agent, states, hasRun }: { agent: Agent; states: ReturnType<typeof taskStates>; hasRun: boolean }) {
  const spec = agent.current_version?.spec;
  const tasks = spec?.tasks ?? [];
  if (!tasks.length) return <div className="ag-small">This version has no tasks.</div>;
  const role = (id: string) => spec?.agents?.find((a) => a.id === id)?.role ?? id;
  return (
    <ol className="op-tasks">
      {tasks.map((task) => {
        const state = states[task.id]?.status ?? 'pending';
        return (
          <li key={task.id} className="op-task">
            <span className={`op-dot${hasRun ? ` op-dot-${state}` : ''}`} aria-hidden="true" />
            <div style={{ minWidth: 0 }}>
              <div className="rc-task-title">{task.description}</div>
              <div className="ag-small">
                {role(task.agent_id)}
                {hasRun && ` · ${DOT[state]}`}
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Transcript({
  conversation,
  selectedId,
  onSelect,
}: {
  conversation: AsyncState<ConversationDetail | null>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  if (conversation.loading) return <Loading padded={false} label="Loading conversation…" />;
  if (conversation.error) return <InlineError error={conversation.error} />;
  const turns = conversation.data?.runs ?? [];
  if (!turns.length) return null;
  return (
    <ol className="rc-transcript" aria-label="Conversation">
      {turns.map((turn) => (
        <li key={turn.id}>
          <button type="button" className="rc-turn" aria-current={turn.id === selectedId ? 'true' : undefined} onClick={() => onSelect(turn.id)}>
            <span className="rc-turn-q">{turn.input}</span>
            <span className="rc-turn-a">
              {turn.status === 'succeeded' ? (turn.output ?? '').slice(0, 280) || '(empty answer)' : <RunStatusPill status={turn.status} />}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}
