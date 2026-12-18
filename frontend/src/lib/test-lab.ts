// Test Lab helpers: assertion catalogue for the editor, readable labels, draft validation,
// and the comparison of two runs. Pure functions; the server evaluates assertions.

import type { Assertion, AssertionType, Evaluation, RunTrace, Suggestion, TestCase, TestCaseInput } from '@/api/operate';
import type { Run } from '@/api/types';
import { duration } from './format';
import { citationLabel, OUTCOME_LABEL, tokensLabel, toolUses } from './trace';

export interface AssertionKind {
  type: AssertionType;
  label: string;
  /** What the person fills in, if anything. */
  field: 'value' | 'pattern' | 'status' | 'number' | 'filename' | 'tool' | null;
  help: string;
}

export const ASSERTION_KINDS: AssertionKind[] = [
  { type: 'output_contains', label: 'Output contains', field: 'value', help: 'The answer includes this text.' },
  { type: 'output_not_contains', label: 'Output does not contain', field: 'value', help: 'The answer never includes this text.' },
  {
    type: 'output_matches_regex',
    label: 'Output matches pattern',
    field: 'pattern',
    help: 'A regular expression (Python syntax, at most 200 characters).',
  },
  { type: 'status_is', label: 'Run ends with status', field: 'status', help: 'How the run must end.' },
  { type: 'max_duration_ms', label: 'Takes at most (ms)', field: 'number', help: 'Measured from start to finish.' },
  {
    type: 'max_total_tokens',
    label: 'Uses at most (tokens)',
    field: 'number',
    help: 'As reported by the provider. Fails as "not measured" when the provider reports no usage.',
  },
  { type: 'cites_any', label: 'Cites a source', field: null, help: 'The answer cites at least one source it used.' },
  { type: 'cites_document', label: 'Cites document', field: 'filename', help: 'The answer cites this uploaded file.' },
  { type: 'tool_used', label: 'Agent calls tool', field: 'tool', help: 'The agent calls this tool at least once (even if it is blocked or declined).' },
  { type: 'tool_not_used', label: 'Agent does not call tool', field: 'tool', help: 'The agent never calls this tool.' },
  { type: 'no_approval_requested', label: 'Asks for no approval', field: null, help: 'The run never waits for a person to approve an action.' },
];

export function kindOf(type: AssertionType): AssertionKind {
  return ASSERTION_KINDS.find((k) => k.type === type) ?? ASSERTION_KINDS[0];
}

/** A new assertion of this type with empty or default values. */
export function blankAssertion(type: AssertionType, tools: string[] = []): Assertion {
  switch (type) {
    case 'output_contains':
    case 'output_not_contains':
      return { type, value: '', case_sensitive: false };
    case 'output_matches_regex':
      return { type, pattern: '', ignore_case: false };
    case 'status_is':
      return { type, status: 'succeeded' };
    case 'max_duration_ms':
      return { type, value: 60_000 };
    case 'max_total_tokens':
      return { type, value: 10_000 };
    case 'cites_document':
      return { type, filename: '' };
    case 'tool_used':
    case 'tool_not_used':
      return { type, tool: tools[0] ?? '' };
    case 'cites_any':
    case 'no_approval_requested':
      return { type };
  }
}

export function describeAssertion(a: Assertion): string {
  switch (a.type) {
    case 'output_contains':
      return `Output contains “${a.value}”${a.case_sensitive ? ' (exact case)' : ''}`;
    case 'output_not_contains':
      return `Output does not contain “${a.value}”${a.case_sensitive ? ' (exact case)' : ''}`;
    case 'output_matches_regex':
      return `Output matches /${a.pattern}/${a.ignore_case ? 'i' : ''}`;
    case 'status_is':
      return `Status is ${a.status}`;
    case 'max_duration_ms':
      return `Takes at most ${a.value.toLocaleString()} ms`;
    case 'max_total_tokens':
      return `Uses at most ${a.value.toLocaleString()} tokens`;
    case 'cites_any':
      return 'Cites at least one source';
    case 'cites_document':
      return `Cites “${a.filename}”`;
    case 'tool_used':
      return `Agent calls “${a.tool}”`;
    case 'tool_not_used':
      return `Agent does not call “${a.tool}”`;
    case 'no_approval_requested':
      return 'Asks for no approval';
  }
}

/** Problems that would make the server reject this assertion (shown before saving). */
export function assertionProblem(a: Assertion): string | null {
  switch (a.type) {
    case 'output_contains':
    case 'output_not_contains':
      if (!a.value.trim()) return 'Enter the text to look for.';
      if (a.value.length > 500) return 'At most 500 characters.';
      return null;
    case 'output_matches_regex':
      if (!a.pattern) return 'Enter a pattern.';
      if (a.pattern.length > 200) return 'At most 200 characters.';
      return null;
    case 'max_duration_ms':
      return Number.isInteger(a.value) && a.value >= 1 && a.value <= 3_600_000 ? null : 'Between 1 and 3,600,000 ms.';
    case 'max_total_tokens':
      return Number.isInteger(a.value) && a.value >= 1 && a.value <= 10_000_000 ? null : 'Between 1 and 10,000,000 tokens.';
    case 'cites_document':
      return a.filename.trim() ? null : 'Enter a file name.';
    case 'tool_used':
    case 'tool_not_used':
      return a.tool ? null : 'Choose a tool.';
    default:
      return null;
  }
}

export interface CaseDraft {
  name: string;
  input: string;
  notes: string;
  assertions: Assertion[];
  source: TestCaseInput['source'];
}

export function emptyDraft(): CaseDraft {
  return { name: '', input: '', notes: '', assertions: [blankAssertion('status_is')], source: 'manual' };
}

export function draftFromCase(c: TestCase): CaseDraft {
  return { name: c.name, input: c.input, notes: c.notes ?? '', assertions: c.assertions, source: c.source === 'suggested' ? 'suggested' : 'manual' };
}

export function draftFromSuggestion(s: Suggestion): CaseDraft {
  return { name: s.name.slice(0, 120), input: s.input ?? '', notes: s.notes ?? '', assertions: s.assertions, source: 'suggested' };
}

export function draftProblems(draft: CaseDraft, maxInput: number): string[] {
  const problems: string[] = [];
  if (!draft.name.trim()) problems.push('Give the case a name.');
  if (draft.name.length > 120) problems.push('The name is longer than 120 characters.');
  if (!draft.input.trim()) problems.push('Write the input the agent is asked.');
  if (draft.input.length > maxInput) problems.push(`The input is longer than ${maxInput} characters.`);
  if (!draft.assertions.length) problems.push('Add at least one assertion.');
  if (draft.assertions.length > 20) problems.push('At most 20 assertions.');
  draft.assertions.forEach((a, i) => {
    const problem = assertionProblem(a);
    if (problem) problems.push(`Assertion ${i + 1}: ${problem}`);
  });
  if (draft.notes.length > 2000) problems.push('Notes are longer than 2,000 characters.');
  return problems;
}

export function draftToInput(draft: CaseDraft): TestCaseInput {
  return {
    name: draft.name.trim(),
    input: draft.input.trim(),
    notes: draft.notes.trim() || null,
    assertions: draft.assertions,
    source: draft.source,
  };
}

export function resultSummary(result: Evaluation | null | undefined): { label: string; tone: 'ok' | 'err' | 'default' } {
  if (!result) return { label: 'Not evaluated', tone: 'default' };
  const total = result.passed_count + result.failed_count;
  return result.passed
    ? { label: `Passed ${result.passed_count}/${total}`, tone: 'ok' }
    : { label: `Failed ${result.failed_count}/${total}`, tone: 'err' };
}

// ── run all ──────────────────────────────────────────────────────────

export type CaseProgress =
  | { state: 'waiting' }
  | { state: 'running'; runId: string; status: Run['status'] }
  | { state: 'done'; runId: string; evaluation: Evaluation }
  | { state: 'error'; message: string; runId?: string }
  | { state: 'skipped' };

export function progressCounts(progress: Record<string, CaseProgress>, order: string[]) {
  let done = 0;
  let passed = 0;
  let failed = 0;
  let errors = 0;
  for (const id of order) {
    const p = progress[id];
    if (!p) continue;
    if (p.state === 'done') {
      done += 1;
      if (p.evaluation.passed) passed += 1;
      else failed += 1;
    } else if (p.state === 'error') {
      done += 1;
      errors += 1;
    }
  }
  const current = order.findIndex((id) => progress[id]?.state === 'running');
  return { done, passed, failed, errors, total: order.length, current: current === -1 ? null : current + 1 };
}

// ── compare ──────────────────────────────────────────────────────────

export interface CompareRow {
  label: string;
  a: string;
  b: string;
  differs: boolean;
}

function toolsLine(trace: RunTrace): string {
  const uses = toolUses(trace.events);
  if (!uses.length) return 'none';
  return uses.map((u) => `${u.tool} (${OUTCOME_LABEL[u.outcome] ?? u.outcome})`).join(', ');
}

function citationsLine(run: Run): string {
  const cited = run.citations.filter((c) => c.cited !== false);
  return cited.length ? cited.map(citationLabel).join('; ') : 'none';
}

/** Side-by-side facts of two runs, each taken from the run record and its events. */
export function compareRuns(a: RunTrace, b: RunTrace): CompareRow[] {
  const row = (label: string, pick: (t: RunTrace) => string): CompareRow => {
    const left = pick(a);
    const right = pick(b);
    return { label, a: left, b: right, differs: left !== right };
  };
  return [
    row('Status', (t) => t.run.status),
    row('Version', (t) => (t.run.version != null ? `v${t.run.version}` : '—')),
    row('Model', (t) => t.run.model ?? '—'),
    row('Dry run', (t) => (t.run.dry_run ? 'yes' : 'no')),
    row('Duration', (t) => duration(t.run.duration_ms)),
    row('Tokens', (t) => tokensLabel(t.run)),
    row('Model calls', (t) => (t.run.usage?.model_calls != null ? String(t.run.usage.model_calls) : 'not measured')),
    row('Tool calls', (t) => toolsLine(t)),
    row('Citations', (t) => citationsLine(t.run)),
    row('Error', (t) => (t.run.error ? `${t.run.error.code}: ${t.run.error.message}` : '—')),
  ];
}
