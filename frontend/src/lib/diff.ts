// Line diff (Myers' O(ND) algorithm) and unified-diff hunks.
//
// Used to compare two immutable versions of an agent: generated files and the
// specification JSON. Pure functions, no dependencies.

export type DiffType = 'equal' | 'add' | 'del';

export interface DiffOp {
  type: DiffType;
  text: string;
  /** 1-based line number in the old text (null for added lines). */
  a: number | null;
  /** 1-based line number in the new text (null for removed lines). */
  b: number | null;
}

export interface LineDiff {
  ops: DiffOp[];
  added: number;
  removed: number;
  /** True when the texts differ too much for a minimal diff; the result then replaces
   * the whole changed region (still correct, just not minimal). */
  approximate: boolean;
}

export interface Hunk {
  aStart: number;
  aLines: number;
  bStart: number;
  bLines: number;
  ops: DiffOp[];
}

/** Split text into lines; a final newline does not start an extra empty line. */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Edit script between two line arrays as [x, y] steps; null when it needs more than maxD edits. */
function myers(a: Int32Array, b: Int32Array, maxD: number): Array<[DiffType, number, number]> | null {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  // trace[d] keeps v[-d-1 .. d+1] as it was at the start of round d.
  const trace: Int32Array[] = [];
  let found = -1;
  const limit = Math.min(max, maxD);
  for (let d = 0; d <= limit && found < 0; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) x = v[offset + k + 1];
      else x = v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return null;

  const steps: Array<[DiffType, number, number]> = [];
  let x = n;
  let y = m;
  for (let d = found; d >= 0; d--) {
    const row = trace[d];
    const at = (k: number) => row[k + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      steps.push(['equal', x - 1, y - 1]);
      x--;
      y--;
    }
    if (d > 0) {
      if (x === prevX) steps.push(['add', x, y - 1]);
      else steps.push(['del', x - 1, y]);
    }
    x = prevX;
    y = prevY;
  }
  steps.reverse();
  return steps;
}

/** Diff two texts line by line. */
export function diffLines(before: string, after: string, maxEdits = 1500): LineDiff {
  const a = splitLines(before);
  const b = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const ids = new Map<string, number>();
  const id = (line: string) => {
    let value = ids.get(line);
    if (value === undefined) {
      value = ids.size;
      ids.set(line, value);
    }
    return value;
  };
  const midA = Int32Array.from(a.slice(start, endA), id);
  const midB = Int32Array.from(b.slice(start, endB), id);

  const ops: DiffOp[] = [];
  for (let i = 0; i < start; i++) ops.push({ type: 'equal', text: a[i], a: i + 1, b: i + 1 });
  const steps = myers(midA, midB, maxEdits);
  const approximate = steps === null;
  if (steps) {
    for (const [type, x, y] of steps) {
      if (type === 'equal') ops.push({ type, text: a[start + x], a: start + x + 1, b: start + y + 1 });
      else if (type === 'del') ops.push({ type, text: a[start + x], a: start + x + 1, b: null });
      else ops.push({ type, text: b[start + y], a: null, b: start + y + 1 });
    }
  } else {
    for (let i = start; i < endA; i++) ops.push({ type: 'del', text: a[i], a: i + 1, b: null });
    for (let j = start; j < endB; j++) ops.push({ type: 'add', text: b[j], a: null, b: j + 1 });
  }
  for (let i = 0; i < a.length - endA; i++) {
    ops.push({ type: 'equal', text: a[endA + i], a: endA + i + 1, b: endB + i + 1 });
  }
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.type === 'add') added++;
    else if (op.type === 'del') removed++;
  }
  return { ops, added, removed, approximate };
}

/** Group changes into hunks with `context` unchanged lines around them. */
export function toHunks(ops: DiffOp[], context = 3): Hunk[] {
  const changed: number[] = [];
  ops.forEach((op, i) => {
    if (op.type !== 'equal') changed.push(i);
  });
  if (!changed.length) return [];
  const ranges: Array<[number, number]> = [];
  for (const i of changed) {
    const lo = Math.max(0, i - context);
    const hi = Math.min(ops.length - 1, i + context);
    const last = ranges[ranges.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else ranges.push([lo, hi]);
  }
  // Lines of each side consumed before index i.
  const beforeA: number[] = [];
  const beforeB: number[] = [];
  let ca = 0;
  let cb = 0;
  for (const op of ops) {
    beforeA.push(ca);
    beforeB.push(cb);
    if (op.type !== 'add') ca++;
    if (op.type !== 'del') cb++;
  }
  return ranges.map(([lo, hi]) => {
    const slice = ops.slice(lo, hi + 1);
    const aLines = slice.filter((op) => op.type !== 'add').length;
    const bLines = slice.filter((op) => op.type !== 'del').length;
    return {
      aStart: aLines ? beforeA[lo] + 1 : beforeA[lo],
      aLines,
      bStart: bLines ? beforeB[lo] + 1 : beforeB[lo],
      bLines,
      ops: slice,
    };
  });
}

export function hunkHeader(h: Hunk): string {
  return `@@ -${h.aStart},${h.aLines} +${h.bStart},${h.bLines} @@`;
}

/** The diff in unified format (as `diff -u` / `git diff` print it). */
export function unifiedDiff(pathA: string, pathB: string, ops: DiffOp[], context = 3): string {
  const hunks = toHunks(ops, context);
  if (!hunks.length) return '';
  const out = [`--- ${pathA}`, `+++ ${pathB}`];
  for (const h of hunks) {
    out.push(hunkHeader(h));
    for (const op of h.ops) out.push(`${op.type === 'add' ? '+' : op.type === 'del' ? '-' : ' '}${op.text}`);
  }
  return `${out.join('\n')}\n`;
}
