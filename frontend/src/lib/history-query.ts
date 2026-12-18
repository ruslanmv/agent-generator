// History filters live in the address (?q=…&agent=…&status=…&kind=…&from=…&to=…), so a
// filtered view can be bookmarked, shared with yourself on another device, and survives
// Back/Forward. Dates are the user's local calendar days; the API receives exact instants.

import type { RunKind, RunQuery } from '@/api/operate';
import type { RunStatus } from '@/api/types';

export interface HistoryFilters {
  q: string;
  agent: string;
  status: RunStatus | '';
  kind: RunKind | '';
  /** Local calendar day, YYYY-MM-DD (inclusive). */
  from: string;
  /** Local calendar day, YYYY-MM-DD (inclusive). */
  to: string;
}

export const EMPTY_FILTERS: HistoryFilters = { q: '', agent: '', status: '', kind: '', from: '', to: '' };

export const RUN_STATUSES: RunStatus[] = [
  'queued',
  'preparing',
  'running',
  'waiting_for_approval',
  'succeeded',
  'failed',
  'cancelled',
  'timed_out',
];
export const RUN_KINDS: RunKind[] = ['run', 'chat', 'test', 'api'];
export const KIND_LABEL: Record<RunKind, string> = { run: 'Run', chat: 'Chat', test: 'Test', api: 'API' };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_QUERY = 200;

function validDay(value: string | null): string {
  if (!value || !DAY.test(value)) return '';
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d ? value : '';
}

export function readFilters(params: URLSearchParams): HistoryFilters {
  const status = params.get('status') ?? '';
  const kind = params.get('kind') ?? '';
  return {
    q: (params.get('q') ?? '').slice(0, MAX_QUERY),
    agent: params.get('agent') ?? '',
    status: (RUN_STATUSES as string[]).includes(status) ? (status as RunStatus) : '',
    kind: (RUN_KINDS as string[]).includes(kind) ? (kind as RunKind) : '',
    from: validDay(params.get('from')),
    to: validDay(params.get('to')),
  };
}

/** The address for these filters: only the ones that are set, in a stable order. */
export function writeFilters(filters: HistoryFilters): URLSearchParams {
  const params = new URLSearchParams();
  const q = filters.q.trim();
  if (q) params.set('q', q.slice(0, MAX_QUERY));
  if (filters.agent) params.set('agent', filters.agent);
  if (filters.status) params.set('status', filters.status);
  if (filters.kind) params.set('kind', filters.kind);
  if (validDay(filters.from)) params.set('from', filters.from);
  if (validDay(filters.to)) params.set('to', filters.to);
  return params;
}

export function hasFilters(filters: HistoryFilters): boolean {
  return writeFilters(filters).toString() !== '';
}

/** Start of a local calendar day as an exact instant (ISO, UTC). */
export function localDayStart(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
}

/** Start of the local day after `day` — the exclusive end of an inclusive range. */
export function localDayEnd(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d + 1, 0, 0, 0, 0).toISOString();
}

/** What GET /runs is asked for these filters. */
export function toRunQuery(filters: HistoryFilters): RunQuery {
  return {
    q: filters.q.trim() || undefined,
    agentId: filters.agent || undefined,
    status: filters.status || undefined,
    kind: filters.kind || undefined,
    since: validDay(filters.from) ? localDayStart(filters.from) : undefined,
    until: validDay(filters.to) ? localDayEnd(filters.to) : undefined,
  };
}
