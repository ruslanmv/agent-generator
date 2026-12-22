// Phones: the agent's name in the top bar opens this panel. It replaces the row of tabs and
// action buttons that sit under the name on wider screens: every tab, the project actions
// (Run, Pipeline, Test Lab, Download code, Runtime) and, for an agent that can chat, its conversations.

import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { runs } from '@/api/endpoints';
import type { Agent, Conversation } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { InlineError, Spinner } from '@/components/ui/feedback';
import { RECENT_CONVERSATIONS, shortConversationList } from '@/lib/conversation-list';
import { timeAgo } from '@/lib/format';
import { destination, destinationPath, PROJECT_TABS, projectPath, type DestinationId } from '@/lib/navigation';
import { usePrefs } from '@/lib/prefs';

const ACTIONS: DestinationId[] = ['run', 'pipeline', 'test', 'export', 'runtime'];

export function AgentTitleMenu({ agent }: { agent: Agent }) {
  const location = useLocation();
  const { developer } = usePrefs();
  const [open, setOpen] = useState(false);
  const [conversations, setConversations] = useState<{ loading: boolean; error: unknown; data: Conversation[] | null }>({
    loading: false,
    error: null,
    data: null,
  });
  // Phones have no other conversation picker, so every conversation the server returns
  // stays one tap away: the list is short until "Show all" is chosen.
  const [showAll, setShowAll] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const canChat = agent.runnable && Boolean(agent.connection_id);
  const base = projectPath(agent.id);
  const tab = location.pathname.startsWith(base) ? location.pathname.slice(base.length).replace(/^\//, '').split('/')[0] : '';
  const currentConversation = tab === 'chat' ? new URLSearchParams(location.search).get('c') : null;

  // Close after choosing anything (the address changes).
  useEffect(() => setOpen(false), [location.pathname, location.search]);

  // Conversations are loaded each time the panel opens, so the list is current.
  useEffect(() => {
    if (!open || !canChat) return;
    let active = true;
    setShowAll(false);
    setConversations((c) => ({ ...c, loading: true, error: null }));
    runs
      .conversations(agent.id)
      .then((data) => active && setConversations({ loading: false, error: null, data }))
      .catch((error) => active && setConversations({ loading: false, error, data: null }));
    return () => {
      active = false;
    };
  }, [open, canChat, agent.id]);

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>('[aria-current], a, button')?.focus();
    const outside = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('touchstart', outside, { passive: true });
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('touchstart', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const current = PROJECT_TABS.find((t) => t.path === tab);
  const chats = conversations.data ?? [];
  const { listed, hidden } = shortConversationList(chats, currentConversation, showAll);

  const revealAll = () => {
    setShowAll(true);
    // Keep the keyboard where the new rows start.
    requestAnimationFrame(() => panel.current?.querySelectorAll<HTMLElement>('.ag-agent-menu-chat')[RECENT_CONVERSATIONS]?.focus());
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className="ag-mobile-titlebtn"
        aria-expanded={open}
        aria-controls="ag-agent-menu"
        aria-label={`${agent.name}${current && current.path ? `, ${current.label}` : ''}. Agent menu`}
        onClick={() => setOpen(!open)}
      >
        {current && current.path && <span className="ag-mobile-titlebtn-kicker">{current.label}</span>}
        <span className="ag-mobile-titlebtn-main">
          <span className="ag-truncate">{agent.name}</span>
          <Icon name="chev-d" size={12} />
        </span>
      </button>
      {open && (
        <div ref={panel} id="ag-agent-menu" className="ag-menu ag-menu-sheet ag-agent-menu">
          <nav aria-label={`${agent.name} sections`}>
            <div className="ag-agent-menu-grid">
              {PROJECT_TABS.map((t) => (
                <Link
                  key={t.id}
                  to={projectPath(agent.id, t.path)}
                  className="ag-menu-item"
                  aria-current={t.path === tab ? 'page' : undefined}
                >
                  {t.label}
                </Link>
              ))}
            </div>
          </nav>
          <div className="ag-menu-sep" />
          <div className="ag-agent-menu-actions" aria-label="Actions" role="group">
            {ACTIONS.map((id) => {
              const d = destination(id);
              return (
                <Link key={id} to={destinationPath(d, agent.id)} className="ag-menu-item" title={d.description}>
                  <Icon name={d.icon} size={15} />
                  {id === 'export' && !developer ? 'Download code' : d.label}
                </Link>
              );
            })}
          </div>
          {canChat && (
            <>
              <div className="ag-menu-sep" />
              <section aria-labelledby="ag-agent-menu-chats">
                <h2 id="ag-agent-menu-chats" className="ag-drawer-heading">Conversations</h2>
                <Link to={projectPath(agent.id, 'chat')} state={{ fresh: Date.now() }} className="ag-menu-item">
                  <Icon name="plus" size={15} />
                  New conversation
                </Link>
                {conversations.loading && !conversations.data && (
                  <div className="ag-row ag-small" style={{ padding: '10px' }}>
                    <Spinner /> Loading conversations…
                  </div>
                )}
                {Boolean(conversations.error) && (
                  <div style={{ padding: '6px 10px' }}>
                    <InlineError error={conversations.error} />
                  </div>
                )}
                {conversations.data?.length === 0 && <div className="ag-small" style={{ padding: '6px 10px' }}>No conversations yet.</div>}
                {listed.map((c) => (
                  <Link
                    key={c.conversation_id}
                    to={`${projectPath(agent.id, 'chat')}?c=${encodeURIComponent(c.conversation_id)}`}
                    className="ag-menu-item ag-agent-menu-chat"
                    aria-current={c.conversation_id === currentConversation ? 'page' : undefined}
                  >
                    <span className="ag-grow ag-truncate">{c.preview || 'Untitled chat'}</span>
                    <span className="ag-small">{timeAgo(c.last_at)}</span>
                  </Link>
                ))}
                {hidden > 0 && (
                  <button type="button" className="ag-menu-item" onClick={revealAll}>
                    <Icon name="chev-d" size={15} />
                    Show all {chats.length} conversations
                  </button>
                )}
              </section>
            </>
          )}
        </div>
      )}
    </>
  );
}
