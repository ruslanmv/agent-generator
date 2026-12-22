import { describe, expect, it } from 'vitest';
import { chatDraftKey, clearChatDraft, loadChatDraft, saveChatDraft } from './chat-drafts';

/** In-memory stand-in for sessionStorage (TEST DOUBLE). */
function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe('chat drafts', () => {
  it('scopes a draft to the user, the agent and the conversation', () => {
    const keys = new Set([
      chatDraftKey('u1', 'a1', null),
      chatDraftKey('u1', 'a1', 'c1'),
      chatDraftKey('u1', 'a2', null),
      chatDraftKey('u2', 'a1', null),
    ]);
    expect(keys.size).toBe(4);
    expect(chatDraftKey('u1', 'a1', null)).toBe(chatDraftKey('u1', 'a1', ''));
  });

  it('keeps each thread’s unsent text separately', () => {
    const store = memoryStorage();
    const a = chatDraftKey('u1', 'agent', 'thread-a');
    const b = chatDraftKey('u1', 'agent', 'thread-b');
    saveChatDraft(a, 'half a question', store);
    saveChatDraft(b, 'another thought', store);
    expect(loadChatDraft(a, store)).toBe('half a question');
    expect(loadChatDraft(b, store)).toBe('another thought');
    clearChatDraft(a, store);
    expect(loadChatDraft(a, store)).toBe('');
    expect(loadChatDraft(b, store)).toBe('another thought');
  });

  it('forgets blank drafts instead of storing them', () => {
    const store = memoryStorage();
    const key = chatDraftKey('u1', 'agent', null);
    saveChatDraft(key, 'text', store);
    saveChatDraft(key, '   \n', store);
    expect(store.map.has(key)).toBe(false);
  });

  it('works when storage is unavailable', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    const key = chatDraftKey('u1', 'agent', null);
    expect(() => saveChatDraft(key, 'text', broken)).not.toThrow();
    expect(loadChatDraft(key, broken)).toBe('');
    expect(loadChatDraft(key, null)).toBe('');
  });
});
