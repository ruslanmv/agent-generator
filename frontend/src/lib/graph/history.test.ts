import { describe, expect, it } from 'vitest';
import { canRedo, canUndo, commit, initHistory, redo, seal, undo } from './history';
import { changeSummary, lineDiff, foldDiff, diffStats } from './diff';
import { draftKey, layoutKey, readDraft, readPositions, writeDraft, writePositions, clearDraft, type KeyValueStore } from './storage';
import { testSpec } from './graph.testkit';

describe('history', () => {
  it('undoes and redoes commits', () => {
    let h = initHistory('a');
    h = commit(h, 'b');
    h = commit(h, 'c');
    expect(canUndo(h)).toBe(true);
    h = undo(h);
    expect(h.present).toBe('b');
    h = undo(h);
    expect(h.present).toBe('a');
    expect(canUndo(h)).toBe(false);
    h = redo(h);
    expect(h.present).toBe('b');
    expect(canRedo(h)).toBe(true);
    h = commit(h, 'x'); // a new change drops the redo branch
    expect(canRedo(h)).toBe(false);
    expect(h.past).toEqual(['a', 'b']);
  });

  it('collapses one field edit session into one step until sealed', () => {
    let h = initHistory('');
    h = commit(h, 'h', 'task:a:description');
    h = commit(h, 'he', 'task:a:description');
    h = commit(h, 'hey', 'task:a:description');
    expect(h.past).toEqual(['']);
    h = seal(h);
    h = commit(h, 'hey!', 'task:a:description');
    expect(h.past).toEqual(['', 'hey']);
    expect(undo(h).present).toBe('hey');
  });

  it('ignores no-op commits and caps its length', () => {
    let h = initHistory(0);
    expect(commit(h, 0)).toBe(h);
    for (let i = 1; i <= 10; i += 1) h = commit(h, i, null, 5);
    expect(h.past).toEqual([5, 6, 7, 8, 9]);
  });
});

describe('diff', () => {
  it('produces a minimal line diff and folds context', () => {
    const before = ['{', '  "a": 1,', '  "b": 2,', '  "c": 3,', '  "d": 4,', '  "e": 5,', '  "f": 6,', '  "g": 7', '}'].join('\n');
    const after = before.replace('"b": 2', '"b": 20').replace('"g": 7', '"g": 7,\n  "h": 8');
    const lines = lineDiff(before, after);
    expect(diffStats(lines)).toEqual({ added: 3, removed: 2 });
    expect(lines.filter((l) => l.type === 'add').map((l) => l.text)).toEqual(['  "b": 20,', '  "g": 7,', '  "h": 8']);
    const folded = foldDiff(lines, 1);
    expect(folded.some((r) => r.type === 'skip')).toBe(true);
    expect(lineDiff('same', 'same')).toEqual([{ type: 'same', text: 'same' }]);
  });

  it('summarises added and removed steps, agents and tools', () => {
    const before = testSpec();
    const after = { ...before, tasks: [...before.tasks.slice(0, 2), { ...before.tasks[2], id: 'final' }], tools: [] };
    expect(changeSummary(before, after)).toEqual(['Added steps: final', 'Removed steps: review', 'Removed tools: web_search']);
    expect(changeSummary(before, before)).toEqual([]);
  });
});

class MemoryStore implements KeyValueStore {
  data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

describe('storage', () => {
  it('scopes keys by account and project', () => {
    expect(draftKey('u1', 'a1')).not.toBe(draftKey('u2', 'a1'));
    expect(layoutKey('u1', 'a1')).not.toBe(draftKey('u1', 'a1'));
  });

  it('round-trips a draft and rejects malformed ones', () => {
    const store = new MemoryStore();
    const key = draftKey('u', 'a');
    expect(writeDraft(store, key, { baseVersion: 3, baseHash: 'sha256:x', spec: testSpec() }, new Date('2026-01-01T00:00:00Z'))).toBe(true);
    const draft = readDraft(store, key);
    expect(draft).toMatchObject({ v: 1, baseVersion: 3, baseHash: 'sha256:x', savedAt: '2026-01-01T00:00:00.000Z' });
    expect(draft?.spec.tasks).toHaveLength(3);
    clearDraft(store, key);
    expect(readDraft(store, key)).toBeNull();
    store.setItem(key, '{not json');
    expect(readDraft(store, key)).toBeNull();
    store.setItem(key, JSON.stringify({ v: 1, spec: { agents: 'no' } }));
    expect(readDraft(store, key)).toBeNull();
    expect(readDraft(null, key)).toBeNull();
  });

  it('keeps only finite numeric positions', () => {
    const store = new MemoryStore();
    const key = layoutKey('u', 'a');
    writePositions(store, key, { 'task:a': { x: 1, y: 2 } });
    store.setItem(key, JSON.stringify({ positions: { 'task:a': { x: 1, y: 2 }, bad: { x: 'no', y: 1 }, worse: null } }));
    expect(readPositions(store, key)).toEqual({ 'task:a': { x: 1, y: 2 } });
    writePositions(store, key, {});
    expect(store.getItem(key)).toBeNull();
  });

  it('reports a full store instead of throwing', () => {
    const full: KeyValueStore = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => {} };
    expect(writeDraft(full, 'k', { baseVersion: 1, baseHash: null, spec: testSpec() })).toBe(false);
  });
});
