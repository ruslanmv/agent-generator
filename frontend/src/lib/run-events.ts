// Reading a run's event list: streamed text, the result, the error, open approvals.

import type { Citation, RunEvent } from '@/api/types';

export type EventData = Record<string, unknown>;

export const str = (value: unknown): string =>
  typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value);

/** Text streamed for the model call in progress. */
export function liveText(events: RunEvent[]): string {
  let text = '';
  for (const event of events) {
    if (event.type === 'model_call' || event.type === 'tool_call') text = '';
    else if (event.type === 'token') text += str((event.data as EventData).text);
  }
  return text;
}

export function resultOf(events: RunEvent[]): { output: string; citations: Citation[] } | null {
  const result = [...events].reverse().find((e) => e.type === 'result');
  if (!result) return null;
  const data = result.data as EventData;
  return { output: str(data.output), citations: (data.citations as Citation[]) ?? [] };
}

export function errorOf(events: RunEvent[]): { code: string; message: string } | null {
  const error = [...events].reverse().find((e) => e.type === 'error');
  if (!error) return null;
  const data = error.data as EventData;
  return { code: str(data.code), message: str(data.message) };
}

/** Approval requests that have not been decided yet. */
export function pendingApprovals(events: RunEvent[]): RunEvent[] {
  const decided = new Set(
    events.filter((e) => e.type === 'approval_decision').map((e) => str((e.data as EventData).approval_id)),
  );
  return events.filter((e) => e.type === 'approval_request' && !decided.has(str((e.data as EventData).approval_id)));
}
