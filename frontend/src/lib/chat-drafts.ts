// Unsent chat messages survive navigation, the drawer, a reload and the phone putting the
// tab to sleep. Each draft belongs to one user, one agent and one conversation ("new" for a
// conversation that has not started), so switching threads never mixes them up.
//
// Kept in sessionStorage: it lasts as long as the tab (including a reload or a restored
// tab) and is not left behind on a shared computer after the tab is closed.

const PREFIX = 'ag.chat-draft';
/** Drafts longer than this are not stored (the message box enforces the real limit). */
const MAX_CHARS = 64_000;

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function storage(): DraftStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null; // storage disabled (private mode, policy)
  }
}

export function chatDraftKey(userId: string | null | undefined, agentId: string, conversationId: string | null): string {
  return [PREFIX, userId || 'anonymous', agentId, conversationId || 'new'].join(':');
}

export function loadChatDraft(key: string, store: DraftStorage | null = storage()): string {
  try {
    return store?.getItem(key) ?? '';
  } catch {
    return '';
  }
}

/** Store the draft, or forget it when it is empty. */
export function saveChatDraft(key: string, text: string, store: DraftStorage | null = storage()): void {
  try {
    if (!text.trim() || text.length > MAX_CHARS) store?.removeItem(key);
    else store?.setItem(key, text);
  } catch {
    /* quota or storage errors: the draft stays in the message box */
  }
}

export function clearChatDraft(key: string, store: DraftStorage | null = storage()): void {
  saveChatDraft(key, '', store);
}
