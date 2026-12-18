import { describe, expect, it } from 'vitest';
import { diffLines, hunkHeader, splitLines, toHunks, unifiedDiff, type DiffOp } from './diff';

/** Rebuild both sides from the edit script: a correct diff always reproduces its inputs. */
function sides(ops: DiffOp[]): [string[], string[]] {
  return [ops.filter((o) => o.type !== 'add').map((o) => o.text), ops.filter((o) => o.type !== 'del').map((o) => o.text)];
}

describe('splitLines', () => {
  it('ignores a single trailing newline and normalises CRLF', () => {
    expect(splitLines('')).toEqual([]);
    expect(splitLines('a\nb\n')).toEqual(['a', 'b']);
    expect(splitLines('a\r\nb')).toEqual(['a', 'b']);
    expect(splitLines('a\n\n')).toEqual(['a', '']);
  });
});

describe('diffLines', () => {
  it('reports no change for identical texts', () => {
    const d = diffLines('x\ny\n', 'x\ny\n');
    expect(d.added).toBe(0);
    expect(d.removed).toBe(0);
    expect(d.ops.every((o) => o.type === 'equal')).toBe(true);
    expect(toHunks(d.ops)).toEqual([]);
  });

  it('finds a minimal edit and numbers lines on both sides', () => {
    const d = diffLines('a\nb\nc\n', 'a\nB\nc\nd\n');
    expect(d.added).toBe(2);
    expect(d.removed).toBe(1);
    expect(d.approximate).toBe(false);
    expect(d.ops).toEqual([
      { type: 'equal', text: 'a', a: 1, b: 1 },
      { type: 'del', text: 'b', a: 2, b: null },
      { type: 'add', text: 'B', a: null, b: 2 },
      { type: 'equal', text: 'c', a: 3, b: 3 },
      { type: 'add', text: 'd', a: null, b: 4 },
    ]);
  });

  it('handles empty sides', () => {
    expect(diffLines('', 'a\nb').ops.map((o) => o.type)).toEqual(['add', 'add']);
    expect(diffLines('a\nb', '').ops.map((o) => o.type)).toEqual(['del', 'del']);
  });

  it('always reproduces both inputs (randomised)', () => {
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let round = 0; round < 200; round++) {
      const a = Array.from({ length: Math.floor(rand() * 30) }, () => 'abcde'[Math.floor(rand() * 5)]);
      const b = Array.from({ length: Math.floor(rand() * 30) }, () => 'abcde'[Math.floor(rand() * 5)]);
      const d = diffLines(a.join('\n'), b.join('\n'));
      const [left, right] = sides(d.ops);
      expect(left).toEqual(a);
      expect(right).toEqual(b);
      // Line numbers count up from 1 on each side.
      expect(d.ops.filter((o) => o.a !== null).map((o) => o.a)).toEqual(a.map((_, i) => i + 1));
      expect(d.ops.filter((o) => o.b !== null).map((o) => o.b)).toEqual(b.map((_, i) => i + 1));
    }
  });

  it('falls back to a whole-region replacement when the edit is too large', () => {
    const a = Array.from({ length: 50 }, (_, i) => `a${i}`).join('\n');
    const b = Array.from({ length: 50 }, (_, i) => `b${i}`).join('\n');
    const d = diffLines(a, b, 10);
    expect(d.approximate).toBe(true);
    expect(d.removed).toBe(50);
    expect(d.added).toBe(50);
    const [left, right] = sides(d.ops);
    expect(left.join('\n')).toBe(a);
    expect(right.join('\n')).toBe(b);
  });
});

describe('hunks and unified output', () => {
  const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
  const after = before.replace('line 3', 'line three').replace('line 18', 'line eighteen');

  it('groups distant changes into separate hunks with context', () => {
    const hunks = toHunks(diffLines(before, after).ops, 2);
    expect(hunks.map(hunkHeader)).toEqual(['@@ -1,5 +1,5 @@', '@@ -16,5 +16,5 @@']);
  });

  it('merges nearby changes into one hunk', () => {
    const near = before.replace('line 5', 'line five');
    const hunks = toHunks(diffLines(after, near).ops, 3);
    expect(hunks.length).toBe(2);
    expect(toHunks(diffLines(before, near.replace('line 3', 'line three')).ops, 3).length).toBe(1);
  });

  it('prints a unified diff', () => {
    expect(unifiedDiff('a/x', 'b/x', diffLines('a\nb\nc\n', 'a\nc\n').ops)).toBe(
      '--- a/x\n+++ b/x\n@@ -1,3 +1,2 @@\n a\n-b\n c\n',
    );
    expect(unifiedDiff('a/x', 'b/x', diffLines('', 'new\n').ops)).toBe('--- a/x\n+++ b/x\n@@ -0,0 +1,1 @@\n+new\n');
    expect(unifiedDiff('a/x', 'b/x', diffLines('same', 'same').ops)).toBe('');
  });
});
