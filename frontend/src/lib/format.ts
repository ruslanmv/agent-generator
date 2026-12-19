import type { Connection, User } from '@/api/types';

// Small display helpers. Timestamps from the API are UTC ISO strings without a zone.

export function parseTime(value: string | null | undefined): Date | null {
  if (!value) return null;
  const text = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function timeAgo(value: string | null | undefined): string {
  const date = parseTime(value);
  if (!date) return '—';
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} d ago`;
  return date.toLocaleDateString();
}

export function dateTime(value: string | null | undefined): string {
  const date = parseTime(value);
  return date ? date.toLocaleString() : '—';
}

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${Math.round(seconds % 60)} s`;
}

export function bytes(size: number | null | undefined): string {
  if (size === null || size === undefined) return '—';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

export function count(n: number | null | undefined, singular: string, plural = `${singular}s`): string {
  const value = n ?? 0;
  return `${value.toLocaleString()} ${value === 1 ? singular : plural}`;
}

export function humanize(id: string): string {
  const text = id.replace(/[_-]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const RUN_STATUS_LABEL: Record<string, string> = {
  pending: 'Pending',
  queued: 'Queued',
  preparing: 'Starting',
  running: 'Running',
  waiting_for_approval: 'Needs approval',
  succeeded: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
  timed_out: 'Timed out',
};

/** Readable lines from an error's `details` (validation problems, runnable-check errors). */
export function detailLines(details: unknown): string[] {
  if (!details) return [];
  const items: unknown[] = Array.isArray(details)
    ? details
    : Array.isArray((details as { errors?: unknown }).errors)
      ? ((details as { errors: unknown[] }).errors)
      : [];
  return items
    .map((item) => {
      if (typeof item === 'string') return item;
      const { field, message, msg } = item as { field?: string; message?: string; msg?: string };
      const text = message ?? msg ?? '';
      return field ? `${field}: ${text}` : text;
    })
    .filter(Boolean);
}

export function userInitials(user: User | null): string {
  if (!user) return '·';
  const name = user.username || user.email || '?';
  const parts = name.replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return (parts[0]?.[0] ?? name[0]).toUpperCase();
}

const KIND_LABEL: Record<string, string> = {
  managed: 'Managed',
  api_key: 'API key',
  local: 'Local',
  ollabridge: 'OllaBridge',
  huggingface: 'Inference Providers',
};

export function connectionLabel(connection: Connection): string {
  return `${connection.name} · ${KIND_LABEL[connection.kind] ?? connection.kind}`;
}
