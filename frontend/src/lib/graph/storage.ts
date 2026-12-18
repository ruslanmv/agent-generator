// What the Pipeline keeps in the browser, scoped by account and project:
//
// - node positions (localStorage): layout only, never part of the spec or its hash;
// - the unsaved draft (sessionStorage): survives a refresh of this tab, and records which
//   version it was based on so a newer version is noticed before saving over it.
//
// No credentials are stored. Unreadable or malformed entries are ignored, not trusted.

import type { Spec } from '@/api/types';
import type { Positions } from './types';

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface DraftRecord {
  v: 1;
  baseVersion: number | null;
  baseHash: string | null;
  spec: Spec;
  savedAt: string;
}

export const layoutKey = (userId: string, agentId: string) => `ag.pipeline.layout.${userId}.${agentId}`;
export const draftKey = (userId: string, agentId: string) => `ag.pipeline.draft.${userId}.${agentId}`;

/** The browser store, or null where storage is unavailable (private mode, sandboxed frame). */
export function browserStore(kind: 'local' | 'session'): KeyValueStore | null {
  try {
    const store = kind === 'local' ? window.localStorage : window.sessionStorage;
    const probe = '__ag_probe__';
    store.setItem(probe, '1');
    store.removeItem(probe);
    return store;
  } catch {
    return null;
  }
}

function readJson(store: KeyValueStore | null, key: string): unknown {
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function write(store: KeyValueStore | null, key: string, value: unknown): boolean {
  if (!store) return false;
  try {
    store.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // quota exceeded or storage disabled: the draft lasts for this visit
  }
}

export function readDraft(store: KeyValueStore | null, key: string): DraftRecord | null {
  const value = readJson(store, key) as Partial<DraftRecord> | null;
  if (!value || value.v !== 1 || !value.spec || typeof value.spec !== 'object') return null;
  const spec = value.spec as Spec;
  if (!Array.isArray(spec.agents) || !Array.isArray(spec.tasks)) return null;
  return {
    v: 1,
    baseVersion: typeof value.baseVersion === 'number' ? value.baseVersion : null,
    baseHash: typeof value.baseHash === 'string' ? value.baseHash : null,
    spec,
    savedAt: typeof value.savedAt === 'string' ? value.savedAt : '',
  };
}

export function writeDraft(store: KeyValueStore | null, key: string, record: Omit<DraftRecord, 'v' | 'savedAt'>, now = new Date()): boolean {
  return write(store, key, { v: 1, ...record, savedAt: now.toISOString() });
}

export function removeKey(store: KeyValueStore | null, key: string): void {
  try {
    store?.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}

export const clearDraft = removeKey;

export function readPositions(store: KeyValueStore | null, key: string): Positions {
  const value = readJson(store, key) as { positions?: Record<string, unknown> } | null;
  const out: Positions = {};
  for (const [node, p] of Object.entries(value?.positions ?? {})) {
    const { x, y } = (p ?? {}) as { x?: unknown; y?: unknown };
    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) out[node] = { x, y };
  }
  return out;
}

export function writePositions(store: KeyValueStore | null, key: string, positions: Positions): boolean {
  if (Object.keys(positions).length === 0) {
    removeKey(store, key);
    return true;
  }
  return write(store, key, { positions });
}
