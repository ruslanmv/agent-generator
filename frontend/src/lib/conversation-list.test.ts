import { describe, expect, it } from 'vitest';
import { RECENT_CONVERSATIONS, shortConversationList } from './conversation-list';

const chats = (n: number) => Array.from({ length: n }, (_, i) => ({ conversation_id: `c${i + 1}` }));
const ids = (list: readonly { conversation_id: string }[]) => list.map((c) => c.conversation_id);

describe('shortConversationList', () => {
  it('lists every conversation when there are only a few', () => {
    const { listed, hidden } = shortConversationList(chats(RECENT_CONVERSATIONS), null, false);
    expect(listed).toHaveLength(RECENT_CONVERSATIONS);
    expect(hidden).toBe(0);
  });

  it('keeps older conversations behind "Show all", never drops them', () => {
    const all = chats(50);
    const short = shortConversationList(all, null, false);
    expect(ids(short.listed)).toEqual(ids(all.slice(0, RECENT_CONVERSATIONS)));
    expect(short.hidden).toBe(50 - RECENT_CONVERSATIONS);

    const full = shortConversationList(all, null, true);
    expect(ids(full.listed)).toEqual(ids(all));
    expect(full.hidden).toBe(0);
  });

  it('shows everything when the open conversation is older than the recent ones', () => {
    const { listed, hidden } = shortConversationList(chats(30), 'c20', false);
    expect(ids(listed)).toContain('c20');
    expect(hidden).toBe(0);
  });

  it('stays short when the open conversation is a recent one', () => {
    const { listed, hidden } = shortConversationList(chats(30), 'c3', false);
    expect(listed).toHaveLength(RECENT_CONVERSATIONS);
    expect(hidden).toBe(30 - RECENT_CONVERSATIONS);
  });

  it('handles an empty list', () => {
    expect(shortConversationList([], 'c1', false)).toEqual({ listed: [], hidden: 0 });
  });
});
