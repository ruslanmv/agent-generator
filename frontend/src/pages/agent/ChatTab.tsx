// Chat with the real agent. Each message starts a run on the server; replies stream in
// live, tool use and approval requests appear as they happen, and answers cite sources.
//
// The open conversation is part of the address (`?c=<id>`), so Back and Forward, links and
// the agent menu on phones all switch threads the same way. Unsent text is kept per
// conversation (lib/chat-drafts) and survives navigation and reloads.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { runs } from '@/api/endpoints';
import { isTerminal, type Run } from '@/api/types';
import { Citations, RunTimeline } from '@/components/run/RunTimeline';
import { errorOf, liveText } from '@/lib/run-events';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { MobileHeaderSlot } from '@/components/shell/MobileHeader';
import { CopyButton } from '@/components/ui/CopyButton';
import { ErrorState, InlineError, Loading, Notice, Spinner } from '@/components/ui/feedback';
import { Select } from '@/components/ui/forms';
import { Markdown } from '@/components/ui/Markdown';
import { RunStatusPill } from '@/components/ui/layout';
import { chatDraftKey, clearChatDraft, loadChatDraft, saveChatDraft } from '@/lib/chat-drafts';
import { duration, timeAgo } from '@/lib/format';
import { destination, destinationPath, projectPath } from '@/lib/navigation';
import { usePrefs } from '@/lib/prefs';
import { useCapabilities, useSession } from '@/lib/session';
import { useAsync } from '@/lib/useAsync';
import { useRunStream } from '@/lib/useRunStream';
import { tokens } from '@/styles/tokens';
import type { AgentTabProps } from './AgentWorkspace';

/** Touch screens: Enter adds a line (the send button sends); keyboards: Enter sends. */
function useCoarsePointer(): boolean {
  const query = '(pointer: coarse)';
  const [coarse, setCoarse] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setCoarse(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return coarse;
}

export function ChatTab({ agent }: AgentTabProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const urlConversation = params.get('c');
  const fresh = (location.state as { fresh?: number } | null)?.fresh;
  // The thread on screen. Its key changes only when the user switches conversations, not
  // when a new conversation gets its id from the first message (that would cut the stream).
  const [thread, setThread] = useState<{ key: string; id: string | null }>(() => ({
    key: urlConversation ?? `new-${Date.now()}`,
    id: urlConversation,
  }));
  const conversations = useAsync(() => runs.conversations(agent.id), [agent.id]);
  const canChat = agent.runnable && Boolean(agent.connection_id);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    setThread((t) => (t.id === urlConversation ? t : { key: urlConversation ?? `new-${Date.now()}`, id: urlConversation }));
  }, [urlConversation]);
  useEffect(() => {
    if (fresh) setThread({ key: `new-${fresh}`, id: null });
  }, [fresh]);

  const open = (id: string | null) => {
    if (id) setParams({ c: id });
    else navigate(location.pathname, { state: { fresh: Date.now() } });
  };

  return (
    <div className="ag-chat">
      {canChat && (
        <MobileHeaderSlot slot="action">
          <button type="button" className="ag-iconbtn" aria-label="New conversation" title="New conversation" onClick={() => open(null)}>
            <Icon name="plus" size={20} />
          </button>
        </MobileHeaderSlot>
      )}
      <aside className="ag-chat-list" aria-label="Conversations" style={{ borderRight: `1px solid ${tokens.border}`, overflow: 'auto', background: tokens.sidebar }}>
        <div style={{ padding: 12 }}>
          <Button size="sm" variant="ghost" style={{ width: '100%' }} onClick={() => open(null)}>
            <Icon name="plus" size={12} /> New chat
          </Button>
        </div>
        {conversations.loading && <Loading padded={false} label="Loading chats…" />}
        {conversations.error && <div style={{ padding: 12 }}><InlineError error={conversations.error} /></div>}
        {conversations.data?.length === 0 && <div className="ag-small" style={{ padding: '4px 14px' }}>No chats yet.</div>}
        {conversations.data?.map((c) => {
          const on = thread.id === c.conversation_id;
          return (
            <button
              key={c.conversation_id}
              type="button"
              className="ag-chat-list-item"
              aria-current={on ? 'true' : undefined}
              onClick={() => open(c.conversation_id)}
            >
              <div className="ag-truncate" style={{ fontSize: 13, color: tokens.ink }}>{c.preview || 'Untitled chat'}</div>
              <div className="ag-small">
                {c.turns} {c.turns === 1 ? 'message' : 'messages'} · {timeAgo(c.last_at)}
              </div>
            </button>
          );
        })}
      </aside>

      {canChat ? (
        <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
          {/* Tablets: the chat list is hidden; switch chats from here. Phones use the agent menu. */}
          <div className="ag-show-narrow ag-hide-mobile" style={{ gap: 8, padding: '10px 16px', borderBottom: `1px solid ${tokens.border}`, alignItems: 'center' }}>
            <Select aria-label="Chats" value={thread.id ?? ''} onChange={(e) => open(e.target.value || null)} style={{ flex: 1, minWidth: 0 }}>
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
            key={thread.key}
            agentId={agent.id}
            agentName={agent.name}
            conversationId={thread.id}
            multiTask={(agent.current_version?.spec.tasks.length ?? 1) > 1}
            onConversation={(id) => {
              conversations.reload();
              if (!mounted.current) return;
              setThread((t) => ({ ...t, id }));
              setParams({ c: id }, { replace: true, state: null });
            }}
          />
        </div>
      ) : (
        <div style={{ padding: 28 }}>
          {!agent.runnable ? (
            <Notice
              tone="info"
              title="Download the code to run this agent"
              action={
                <Link to={destinationPath(destination('export'), agent.id)} className="ag-btn ag-btn-primary ag-btn-sm">
                  <Icon name="download" size={13} /> Download code
                </Link>
              }
            >
              Agents built for {agent.framework} can be exported and run on your own machine, but not chatted with in this app. Only LangGraph agents run here.
            </Notice>
          ) : (
            <Notice
              tone="warn"
              title="Connect an AI model to get started."
              action={
                <Link to={projectPath(agent.id, 'settings')} className="ag-btn ag-btn-primary ag-btn-sm">
                  <Icon name="llm" size={13} /> Configure model
                </Link>
              }
            >
              Choose the AI model this agent uses in Configure. If you have none yet, connect one in Settings → AI models.
            </Notice>
          )}
        </div>
      )}
    </div>
  );
}

/** The element that scrolls the thread: its own box on wide screens, the page area on phones. */
function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') return node;
  }
  return null;
}

/**
 * Follow new messages and streamed text while the reader is at the bottom; once they scroll
 * up, keep their place and offer a button back to the latest message.
 */
function useFollowBottom(content: RefObject<HTMLElement>) {
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const [away, setAway] = useState(false);
  const pinned = useRef(true);

  useEffect(() => {
    const find = () => setScroller(scrollParent(content.current));
    find();
    const phone = window.matchMedia('(max-width: 767px)');
    phone.addEventListener('change', find);
    return () => phone.removeEventListener('change', find);
  }, [content]);

  useEffect(() => {
    if (!scroller) return;
    const measure = () => {
      const gap = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      pinned.current = gap < 96;
      setAway(gap > 280);
    };
    measure();
    scroller.addEventListener('scroll', measure, { passive: true });
    return () => scroller.removeEventListener('scroll', measure);
  }, [scroller]);

  useEffect(() => {
    const el = content.current;
    if (!el || !scroller || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) scroller.scrollTop = scroller.scrollHeight;
      else setAway(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 280);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [content, scroller]);

  const toBottom = useCallback(() => {
    if (!scroller) return;
    pinned.current = true;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: reduce ? 'auto' : 'smooth' });
  }, [scroller]);
  const pin = useCallback(() => {
    pinned.current = true;
  }, []);
  return { away, toBottom, pin };
}

function Thread({
  agentId,
  agentName,
  conversationId,
  multiTask,
  onConversation,
}: {
  agentId: string;
  agentName: string;
  conversationId: string | null;
  multiTask: boolean;
  onConversation: (id: string) => void;
}) {
  const { limits } = useCapabilities();
  const { user } = useSession();
  const coarse = useCoarsePointer();
  const [turns, setTurns] = useState<Run[]>([]);
  const [loading, setLoading] = useState(Boolean(conversationId));
  const [loadError, setLoadError] = useState<unknown>(null);
  // The conversation's id, once it has one (a new conversation gets it with the first reply).
  const [threadId, setThreadId] = useState(conversationId);
  const draftKey = chatDraftKey(user?.id, agentId, threadId);
  const [message, setMessageState] = useState(() => loadChatDraft(chatDraftKey(user?.id, agentId, conversationId)));
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<unknown>(null);
  const content = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const convo = useRef<string | null>(conversationId);
  const { away, toBottom, pin } = useFollowBottom(content);

  const setMessage = (text: string) => {
    setMessageState(text);
    saveChatDraft(draftKey, text);
  };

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

  // The message box grows with its text, up to about eight lines, then scrolls.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 208)}px`;
  }, [message]);

  const live = turns.find((t) => !isTerminal(t.status)) ?? null;
  const replaceTurn = useCallback((run: Run) => setTurns((all) => all.map((t) => (t.id === run.id ? run : t))), []);

  const send = async () => {
    const text = message.trim();
    if (!text || sending || live) return;
    setSending(true);
    setSendError(null);
    try {
      const run = await runs.chat(agentId, text, convo.current);
      pin();
      setTurns((all) => [...all, run]);
      clearChatDraft(draftKey);
      setMessageState('');
      if (!convo.current && run.conversation_id) {
        convo.current = run.conversation_id;
        setThreadId(run.conversation_id);
        onConversation(run.conversation_id);
      }
    } catch (err) {
      // The text stays in the box (and in the draft) so it can be sent again.
      setSendError(err);
    } finally {
      setSending(false);
    }
  };

  const retry = async (run: Run) => {
    setSendError(null);
    try {
      const next = await runs.retry(run.id);
      pin();
      setTurns((all) => [...all, next]);
    } catch (err) {
      setSendError(err);
    }
  };

  return (
    <div className="ag-thread" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }}>
      <div className="ag-chat-scroll" style={{ flex: 1, overflow: 'auto', padding: '24px 28px' }}>
        <div ref={content} className="ag-thread-content">
          {loading && <Loading label="Loading chat…" />}
          {Boolean(loadError) && <ErrorState error={loadError} />}
          {!loading && !turns.length && !loadError && (
            <div className="ag-chat-empty">
              <h2>Start a conversation with your agent.</h2>
              <p>Replies come from {agentName}&apos;s AI model, using its tools and documents.</p>
              <Button variant="ghost" size="sm" onClick={() => input.current?.focus()}>
                <Icon name="chat" size={13} /> Message your agent
              </Button>
            </div>
          )}
          <div className="ag-thread-turns">
            {turns.map((turn) =>
              turn.id === live?.id ? (
                <LiveTurn key={turn.id} run={turn} multiTask={multiTask} onFinished={replaceTurn} />
              ) : (
                <Turn key={turn.id} run={turn} onRetry={() => void retry(turn)} />
              ),
            )}
          </div>
        </div>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        className="ag-chat-composer"
      >
        {away && (
          <button type="button" className="ag-chat-jump" aria-label="Scroll to the latest message" onClick={toBottom}>
            <Icon name="arrow-down" size={16} />
          </button>
        )}
        <div className="ag-composer-wrap">
          <InlineError error={sendError} />
          <div className="ag-composer-box">
            <textarea
              ref={input}
              className="ag-composer-input"
              aria-label="Message"
              aria-describedby={coarse ? undefined : 'ag-composer-hint'}
              rows={1}
              maxLength={limits.max_input_chars}
              placeholder="Message your agent…"
              value={message}
              enterKeyHint={coarse ? 'enter' : 'send'}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !coarse && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            {live ? (
              <StopButton runId={live.id} />
            ) : (
              <button
                type="submit"
                className="ag-composer-send"
                aria-label="Send"
                disabled={!message.trim() || sending}
                // Keep the keyboard open on phones: the tap does not take focus from the box.
                onPointerDown={(e) => e.pointerType !== 'mouse' && e.preventDefault()}
              >
                {sending ? <Spinner /> : <Icon name="arrow-up" size={18} />}
              </button>
            )}
          </div>
          {!coarse && (
            <p id="ag-composer-hint" className="ag-composer-hint">
              {live ? 'Waiting for the reply. You can keep typing.' : 'Enter to send, Shift+Enter for a new line'}
            </p>
          )}
        </div>
      </form>
    </div>
  );
}

function StopButton({ runId }: { runId: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="ag-composer-send ag-composer-stop"
      aria-label="Stop"
      title="Stop"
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
      {busy ? <Spinner /> : <Icon name="stop" size={14} />}
    </button>
  );
}

function UserBubble({ text }: { text: string }) {
  return <div className="ag-bubble-user">{text}</div>;
}

function Turn({ run, onRetry }: { run: Run; onRetry: () => void }) {
  const { developer } = usePrefs();
  return (
    <div className="ag-turn">
      <UserBubble text={run.input} />
      <div className="ag-turn-reply">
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
        <div className="ag-turn-meta">
          {run.status === 'succeeded' && run.output && <CopyButton text={run.output} label="Copy reply" />}
          <Link to={`/history/${run.id}`} className="ag-turn-link">Details</Link>
          <span className="ag-small">
            {run.duration_ms !== null && duration(run.duration_ms)}
            {developer && run.usage?.total_tokens ? ` · ${run.usage.total_tokens} tokens` : ''}
            {developer && run.model ? ` · ${run.model}` : ''}
          </span>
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
    <div className="ag-turn">
      <UserBubble text={run.input} />
      <div className="ag-turn-reply ag-stack" style={{ gap: 10 }} aria-live="polite" aria-busy={!stream.done}>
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
