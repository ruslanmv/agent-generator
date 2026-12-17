// Chat with the real agent. Each message starts a run on the server; replies stream in
// live, tool use and approval requests appear as they happen, and answers cite sources.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { runs } from '@/api/endpoints';
import { isTerminal, type Run } from '@/api/types';
import { Citations, RunTimeline } from '@/components/run/RunTimeline';
import { errorOf, liveText } from '@/lib/run-events';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { ErrorState, InlineError, Loading, Notice, Spinner } from '@/components/ui/feedback';
import { Select, Textarea } from '@/components/ui/forms';
import { Markdown } from '@/components/ui/Markdown';
import { RunStatusPill } from '@/components/ui/layout';
import { duration, timeAgo } from '@/lib/format';
import { usePrefs } from '@/lib/prefs';
import { useCapabilities } from '@/lib/session';
import { useAsync } from '@/lib/useAsync';
import { useRunStream } from '@/lib/useRunStream';
import { tokens } from '@/styles/tokens';
import type { AgentTabProps } from './AgentWorkspace';

export function ChatTab({ agent }: AgentTabProps) {
  const [conversationId, setConversationId] = useState<string | null>(null);
  // Remount the thread only when the user switches chats, not when a new chat gets its id.
  const [threadKey, setThreadKey] = useState('new');
  const open = (id: string | null) => {
    setConversationId(id);
    setThreadKey(id ?? `new-${Date.now()}`);
  };
  const conversations = useAsync(() => runs.conversations(agent.id), [agent.id]);
  const canChat = agent.runnable && Boolean(agent.connection_id);

  return (
    <div className="ag-chat" style={{ height: 'calc(100vh - 190px)', minHeight: 420 }}>
      <aside className="ag-chat-list" style={{ borderRight: `1px solid ${tokens.border}`, overflow: 'auto', background: tokens.surface }}>
        <div style={{ padding: 12 }}>
          <Button size="sm" variant="ghost" style={{ width: '100%', background: '#fff' }} onClick={() => open(null)}>
            <Icon name="plus" size={12} /> New chat
          </Button>
        </div>
        {conversations.loading && <Loading padded={false} label="Loading chats…" />}
        {conversations.error && <div style={{ padding: 12 }}><InlineError error={conversations.error} /></div>}
        {conversations.data?.length === 0 && <div className="ag-small" style={{ padding: '4px 14px' }}>No chats yet.</div>}
        {conversations.data?.map((c) => (
          <button
            key={c.conversation_id}
            type="button"
            onClick={() => open(c.conversation_id)}
            style={{
              display: 'block',
              width: '100%',
              textAlign: 'left',
              border: 'none',
              borderLeft: `2px solid ${conversationId === c.conversation_id ? tokens.accent : 'transparent'}`,
              background: conversationId === c.conversation_id ? '#fff' : 'transparent',
              padding: '10px 14px',
              cursor: 'pointer',
            }}
          >
            <div style={{ fontSize: 13, color: tokens.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {c.preview || 'Untitled chat'}
            </div>
            <div className="ag-small">
              {c.turns} {c.turns === 1 ? 'message' : 'messages'} · {timeAgo(c.last_at)}
            </div>
          </button>
        ))}
      </aside>

      {canChat ? (
        <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
          {/* On narrow screens the chat list is hidden; switch chats from here instead. */}
          <div className="ag-show-narrow" style={{ gap: 8, padding: '10px 16px', borderBottom: `1px solid ${tokens.border}`, alignItems: 'center' }}>
            <Select aria-label="Chats" value={conversationId ?? ''} onChange={(e) => open(e.target.value || null)} style={{ flex: 1, minWidth: 0 }}>
              <option value="">New chat</option>
              {conversations.data?.map((c) => (
                <option key={c.conversation_id} value={c.conversation_id}>
                  {c.preview || 'Untitled chat'}
                </option>
              ))}
            </Select>
            <Button size="sm" variant="ghost" aria-label="New chat" onClick={() => open(null)}>
              <Icon name="plus" size={12} />
            </Button>
          </div>
          <Thread
            key={threadKey}
            agentId={agent.id}
            conversationId={conversationId}
            multiTask={(agent.current_version?.spec.tasks.length ?? 1) > 1}
            onConversation={(id) => {
              setConversationId(id);
              conversations.reload();
            }}
          />
        </div>
      ) : (
        <div style={{ padding: 28 }}>
          <Notice tone="warn" title="This agent can't chat yet">
            {!agent.runnable
              ? `Agents built for ${agent.framework} can be exported and run on your own machine, but not in this app. Only LangGraph agents run here.`
              : (
                <>
                  Choose a model connection first.{' '}
                  <Link to={`/agents/${agent.id}/settings`} style={{ color: tokens.accent }}>Open Settings</Link>
                </>
              )}
          </Notice>
        </div>
      )}
    </div>
  );
}

function Thread({
  agentId,
  conversationId,
  multiTask,
  onConversation,
}: {
  agentId: string;
  conversationId: string | null;
  multiTask: boolean;
  onConversation: (id: string) => void;
}) {
  const { limits } = useCapabilities();
  const [turns, setTurns] = useState<Run[]>([]);
  const [loading, setLoading] = useState(Boolean(conversationId));
  const [loadError, setLoadError] = useState<unknown>(null);
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<unknown>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const convo = useRef<string | null>(conversationId);

  useEffect(() => {
    if (!conversationId) return;
    let active = true;
    runs
      .conversation(agentId, conversationId)
      .then((detail) => active && setTurns(detail.runs))
      .catch((err) => active && setLoadError(err))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [agentId, conversationId]);

  const live = turns.find((t) => !isTerminal(t.status)) ?? null;

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [turns.length]);

  const replaceTurn = useCallback((run: Run) => setTurns((all) => all.map((t) => (t.id === run.id ? run : t))), []);

  const send = async () => {
    const text = message.trim();
    if (!text || sending || live) return;
    setSending(true);
    setSendError(null);
    try {
      const run = await runs.chat(agentId, text, convo.current);
      setTurns((all) => [...all, run]);
      setMessage('');
      if (!convo.current && run.conversation_id) {
        convo.current = run.conversation_id;
        onConversation(run.conversation_id);
      }
    } catch (err) {
      setSendError(err);
    } finally {
      setSending(false);
    }
  };

  const retry = async (run: Run) => {
    setSendError(null);
    try {
      const next = await runs.retry(run.id);
      setTurns((all) => [...all, next]);
    } catch (err) {
      setSendError(err);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }}>
      <div className="ag-chat-scroll" style={{ flex: 1, overflow: 'auto', padding: '20px 28px' }}>
        {loading && <Loading label="Loading chat…" />}
        {Boolean(loadError) && <ErrorState error={loadError} />}
        {!loading && !turns.length && !loadError && (
          <div style={{ color: tokens.muted, fontSize: 14, padding: '40px 0', textAlign: 'center' }}>
            Ask your agent something. Replies come from the agent&apos;s model, using its tools and documents.
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 22, maxWidth: 820, margin: '0 auto' }}>
          {turns.map((turn) =>
            turn.id === live?.id ? (
              <LiveTurn key={turn.id} run={turn} multiTask={multiTask} onFinished={replaceTurn} />
            ) : (
              <Turn key={turn.id} run={turn} onRetry={() => void retry(turn)} />
            ),
          )}
        </div>
        <div ref={bottom} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        className="ag-chat-composer"
        style={{ borderTop: `1px solid ${tokens.border}`, padding: '12px 28px 16px', background: '#fff' }}
      >
        <div style={{ maxWidth: 820, margin: '0 auto' }} className="ag-stack">
          <InlineError error={sendError} />
          <div className="ag-row" style={{ alignItems: 'flex-end' }}>
            <Textarea
              aria-label="Message"
              rows={2}
              maxLength={limits.max_input_chars}
              placeholder={live ? 'Waiting for the reply…' : 'Message your agent  (Enter to send, Shift+Enter for a new line)'}
              value={message}
              disabled={Boolean(live)}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              style={{ minHeight: 48 }}
            />
            {live ? (
              <StopButton runId={live.id} />
            ) : (
              <Button type="submit" variant="primary" disabled={!message.trim() || sending} aria-label="Send">
                {sending ? <Spinner /> : <Icon name="send" size={15} />}
              </Button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}

function StopButton({ runId }: { runId: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="ghost"
      aria-label="Stop"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await runs.cancel(runId);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Icon name="stop" size={12} /> Stop
    </Button>
  );
}

function UserBubble({ text }: { text: string }) {
  return <div className="ag-bubble-user">{text}</div>;
}

function Turn({ run, onRetry }: { run: Run; onRetry: () => void }) {
  const { developer } = usePrefs();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <UserBubble text={run.input} />
      <div>
        {run.status === 'succeeded' ? (
          <>
            <Markdown className="ag-answer" text={run.output ?? ''} />
            <Citations citations={run.citations} />
          </>
        ) : (
          <div className="ag-stack" style={{ gap: 8 }}>
            <div className="ag-row"><RunStatusPill status={run.status} /></div>
            {run.error && <InlineError error={new Error(run.error.message)} />}
            {['failed', 'timed_out', 'cancelled'].includes(run.status) && (
              <div><Button size="sm" variant="ghost" onClick={onRetry}><Icon name="refresh" size={12} /> Try again</Button></div>
            )}
          </div>
        )}
        <div className="ag-small" style={{ marginTop: 6 }}>
          <Link to={`/activity/${run.id}`}>Details</Link>
          {run.duration_ms !== null && ` · ${duration(run.duration_ms)}`}
          {developer && run.usage?.total_tokens ? ` · ${run.usage.total_tokens} tokens` : ''}
          {developer && run.model ? ` · ${run.model}` : ''}
        </div>
      </div>
    </div>
  );
}

function LiveTurn({ run, multiTask, onFinished }: { run: Run; multiTask: boolean; onFinished: (run: Run) => void }) {
  const { developer } = usePrefs();
  const { tools } = useCapabilities();
  const stream = useRunStream(run.id);
  const status = stream.status ?? run.status;

  useEffect(() => {
    if (!stream.done) return;
    runs.get(run.id).then(onFinished).catch(() => {
      /* keep the streamed view; the details page can be opened */
    });
  }, [stream.done, run.id, onFinished]);

  const text = liveText(stream.events);
  const failure = errorOf(stream.events);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <UserBubble text={run.input} />
      <div className="ag-stack" style={{ gap: 10 }}>
        <div className="ag-row">
          <RunStatusPill status={status} />
          {stream.error && <span className="ag-small">{stream.error.message}</span>}
        </div>
        <RunTimeline
          events={stream.events}
          catalog={tools}
          developer={developer}
          multiTask={multiTask}
          canDecide={status === 'waiting_for_approval'}
          onDecide={(approvalId, approved) => runs.decide(run.id, approvalId, approved)}
        />
        {text && (
          <div className="ag-answer">
            {text}
            <span className="ag-cursor" />
          </div>
        )}
        {failure && <InlineError error={new Error(failure.message)} />}
      </div>
    </div>
  );
}
