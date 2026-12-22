// The short conversation list on phones (the agent menu), where it is the only way to
// reopen a conversation: recent ones first, every other one behind "Show all".

/** How many recent conversations the short list shows before "Show all". */
export const RECENT_CONVERSATIONS = 15;

/**
 * What the short list shows. All conversations once the person asks for them, or when the
 * open conversation is older than the recent ones (it is never hidden); otherwise the most
 * recent `limit`. `hidden` is how many wait behind "Show all".
 */
export function shortConversationList<T extends { conversation_id: string }>(
  all: readonly T[],
  current: string | null,
  showAll: boolean,
  limit: number = RECENT_CONVERSATIONS,
): { listed: readonly T[]; hidden: number } {
  const expanded = showAll || all.findIndex((c) => c.conversation_id === current) >= limit;
  const listed = expanded ? all : all.slice(0, limit);
  return { listed, hidden: all.length - listed.length };
}
