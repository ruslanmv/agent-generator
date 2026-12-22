// HTTP client for the agent-generator API (`/api/v1`).
//
// * Web: the session lives in httpOnly cookies set by the backend; JavaScript never sees a
//   token. Requests are same-origin (Vite proxies /api in development, the backend serves
//   the app in production).
// * Desktop/mobile shells talk to a remote backend (VITE_API_URL). Cookies do not cross
//   sites there, so the access token is kept in memory and the refresh token in the
//   platform's secure store.
//
// Every error the API returns has one shape: {"error": {code, message, request_id, details}}.
// It surfaces here as an `ApiError` the UI can show as-is.

import { secureStore } from '@/lib/platform';

const API_BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');
const USES_TOKENS = API_BASE !== '';
const REFRESH_KEY = 'ag.refresh_token';

/**
 * Whether the session lives in this browser's cookies (the web app, served with its API).
 * Desktop and mobile shells hold a bearer token instead, which a plain link to an API page
 * cannot carry: flows that start with such a link and need the signed-in user (connecting
 * Hugging Face models) are offered only when this is true.
 */
export const SESSION_IN_COOKIES = !USES_TOKENS;

export function apiUrl(path: string): string {
  return `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, requestId: string | null = null, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

/** Human-readable text for any thrown value. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

// ── tokens (desktop/mobile shells only) ─────────────────────────────

let accessToken: string | null = null;

export async function rememberTokens(access: string, refresh: string): Promise<void> {
  if (!USES_TOKENS) return; // the browser keeps the session in httpOnly cookies
  accessToken = access;
  await secureStore.set(REFRESH_KEY, refresh);
}

export async function forgetTokens(): Promise<void> {
  accessToken = null;
  if (USES_TOKENS) await secureStore.delete(REFRESH_KEY);
}

// Older builds kept a token in localStorage; never read it, and remove it.
try {
  localStorage.removeItem('ag.access_token');
} catch {
  /* storage unavailable */
}

let refreshing: Promise<boolean> | null = null;

/** Exchange the refresh token for a new session. Concurrent callers share one request. */
async function refreshSession(): Promise<boolean> {
  if (!refreshing) {
    refreshing = (async () => {
      try {
        const stored = USES_TOKENS ? await secureStore.get(REFRESH_KEY) : null;
        if (USES_TOKENS && !stored) return false;
        const res = await fetch(apiUrl('/api/v1/auth/refresh'), {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(stored ? { refresh_token: stored } : {}),
        });
        if (!res.ok) return false;
        const pair = (await res.json()) as { access_token: string; refresh_token: string };
        await rememberTokens(pair.access_token, pair.refresh_token);
        return true;
      } catch {
        return false;
      } finally {
        setTimeout(() => {
          refreshing = null;
        }, 0);
      }
    })();
  }
  return refreshing;
}

/** Called when the session is gone for good (refresh failed). */
let onSessionLost: () => void = () => {};
export function setSessionLostHandler(handler: () => void): void {
  onSessionLost = handler;
}

// ── requests ─────────────────────────────────────────────────────────

export interface RequestOptions {
  method?: string;
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  signal?: AbortSignal;
  /** Do not try to refresh the session on 401 (used by the auth endpoints themselves). */
  noRefresh?: boolean;
}

function withQuery(path: string, query?: RequestOptions['query']): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}

async function toApiError(res: Response): Promise<ApiError> {
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    /* not JSON */
  }
  const error = (payload as { error?: { code?: string; message?: string; request_id?: string; details?: unknown } } | null)
    ?.error;
  if (error?.code) {
    return new ApiError(res.status, error.code, error.message ?? 'Request failed.', error.request_id ?? null, error.details);
  }
  return new ApiError(
    res.status,
    `http_${res.status}`,
    res.status >= 500 ? 'The server had a problem. Try again in a moment.' : `Request failed (HTTP ${res.status}).`,
    res.headers.get('x-request-id'),
  );
}

export async function rawRequest(path: string, options: RequestOptions = {}, retried = false): Promise<Response> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (options.body instanceof FormData) {
    body = options.body;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  let res: Response;
  try {
    res = await fetch(apiUrl(withQuery(path, options.query)), {
      method: options.method ?? (body === undefined ? 'GET' : 'POST'),
      credentials: 'include',
      headers,
      body,
      signal: options.signal,
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError(0, 'network_error', "Can't reach the server. Check your connection and try again.");
  }

  if (res.status === 401 && !options.noRefresh && !retried) {
    if (await refreshSession()) return rawRequest(path, options, true);
    onSessionLost();
  }
  if (!res.ok) throw await toApiError(res);
  return res;
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const res = await rawRequest(path, options);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// ── server-sent events over fetch ────────────────────────────────────

export interface StreamMessage {
  event: string;
  id: number | null;
  data: Record<string, unknown>;
}

/**
 * Read a server-sent event stream. Uses fetch (not EventSource) so it works with both
 * cookies and bearer tokens. Resolves when the server closes the stream.
 */
export async function readEventStream(
  path: string,
  onMessage: (message: StreamMessage) => void,
  signal: AbortSignal,
  query?: RequestOptions['query'],
): Promise<void> {
  const res = await rawRequest(path, { query, signal });
  if (!res.body) throw new ApiError(0, 'stream_unavailable', 'This browser cannot read live updates.');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf('\n\n');
      let event = 'message';
      let id: number | null = null;
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith(':')) continue; // keep-alive comment
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('id:')) id = Number(line.slice(3).trim());
        else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      }
      if (!data.length) continue;
      try {
        onMessage({ event, id, data: JSON.parse(data.join('\n')) as Record<string, unknown> });
      } catch {
        /* ignore a malformed message rather than stopping the stream */
      }
    }
  }
}

/** Download a binary response; returns its bytes and the server's file name. */
export async function download(path: string, query?: RequestOptions['query']): Promise<{ bytes: Uint8Array; filename: string; headers: Headers }> {
  const res = await rawRequest(path, { query });
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { bytes, filename: match?.[1] ?? 'download', headers: res.headers };
}
