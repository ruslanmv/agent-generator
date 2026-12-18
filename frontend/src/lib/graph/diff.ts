// A line diff (longest common subsequence) for showing a draft spec against the saved one,
// and a summary of added/removed steps, agents and tools.

import type { Spec } from '@/api/types';

export type DiffLine = { type: 'same' | 'add' | 'del'; text: string };

/** Beyond this many line pairs the diff is shown as a whole replacement. */
const MAX_CELLS = 4_000_000;

export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  // Common prefix and suffix first: most edits touch a few lines.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const head: DiffLine[] = a.slice(0, start).map((text) => ({ type: 'same', text }));
  const tail: DiffLine[] = a.slice(endA).map((text) => ({ type: 'same', text }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  if (n * m > MAX_CELLS) {
    return [...head, ...midA.map((text) => ({ type: 'del' as const, text })), ...midB.map((text) => ({ type: 'add' as const, text })), ...tail];
  }
  // lcs[i][j] = LCS length of midA[i:] and midB[j:]
  const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i][j] = midA[i] === midB[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const middle: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (midA[i] === midB[j]) {
      middle.push({ type: 'same', text: midA[i] });
      i += 1;
      j += 1;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      middle.push({ type: 'del', text: midA[i] });
      i += 1;
    } else {
      middle.push({ type: 'add', text: midB[j] });
      j += 1;
    }
  }
  while (i < n) middle.push({ type: 'del', text: midA[i++] });
  while (j < m) middle.push({ type: 'add', text: midB[j++] });
  return [...head, ...middle, ...tail];
}

export type DiffRow = DiffLine | { type: 'skip'; count: number };

/** Keep `context` unchanged lines around each change; fold the rest. */
export function foldDiff(lines: DiffLine[], context = 3): DiffRow[] {
  const keep = lines.map(() => false);
  lines.forEach((line, index) => {
    if (line.type === 'same') return;
    for (let k = Math.max(0, index - context); k <= Math.min(lines.length - 1, index + context); k += 1) keep[k] = true;
  });
  const rows: DiffRow[] = [];
  let skipped = 0;
  lines.forEach((line, index) => {
    if (keep[index]) {
      if (skipped) rows.push({ type: 'skip', count: skipped });
      skipped = 0;
      rows.push(line);
    } else skipped += 1;
  });
  if (skipped) rows.push({ type: 'skip', count: skipped });
  return rows;
}

export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  return {
    added: lines.filter((l) => l.type === 'add').length,
    removed: lines.filter((l) => l.type === 'del').length,
  };
}

/** What changed between two specs, in words (added/removed steps, agents, tools). */
export function changeSummary(before: Spec, after: Spec): string[] {
  const lines: string[] = [];
  const compare = (label: string, a: { id: string }[], b: { id: string }[]) => {
    const was = new Set(a.map((x) => x.id));
    const now = new Set(b.map((x) => x.id));
    const added = [...now].filter((id) => !was.has(id));
    const removed = [...was].filter((id) => !now.has(id));
    if (added.length) lines.push(`Added ${label}: ${added.join(', ')}`);
    if (removed.length) lines.push(`Removed ${label}: ${removed.join(', ')}`);
  };
  compare('steps', before.tasks, after.tasks);
  compare('agents', before.agents, after.agents);
  compare('tools', before.tools ?? [], after.tools ?? []);
  return lines;
}
