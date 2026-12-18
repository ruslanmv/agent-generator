// Unit tests for the Test Lab helpers. Runs and events below are hand-written test inputs.

import { describe, expect, it } from 'vitest';
import type { Evaluation, RunTrace } from '@/api/operate';
import type { Run } from '@/api/types';
import {
  ASSERTION_KINDS,
  assertionProblem,
  blankAssertion,
  compareRuns,
  describeAssertion,
  draftProblems,
  draftToInput,
  emptyDraft,
  progressCounts,
  resultSummary,
} from './test-lab';

describe('assertions', () => {
  it('has a blank, describable form for every assertion type', () => {
    for (const kind of ASSERTION_KINDS) {
      const blank = blankAssertion(kind.type, ['calculator']);
      expect(blank.type).toBe(kind.type);
      expect(describeAssertion(blank).length).toBeGreaterThan(0);
    }
  });

  it('finds the problems the server would reject', () => {
    expect(assertionProblem({ type: 'output_contains', value: ' ', case_sensitive: false })).toMatch(/text/);
    expect(assertionProblem({ type: 'output_matches_regex', pattern: 'a'.repeat(201), ignore_case: false })).toMatch(/200/);
    expect(assertionProblem({ type: 'max_duration_ms', value: 0 })).not.toBeNull();
    expect(assertionProblem({ type: 'max_total_tokens', value: 1.5 })).not.toBeNull();
    expect(assertionProblem({ type: 'tool_used', tool: '' })).toMatch(/tool/);
    expect(assertionProblem({ type: 'cites_any' })).toBeNull();
  });

  it('validates a whole draft before saving', () => {
    const draft = emptyDraft();
    expect(draftProblems(draft, 100)).toEqual(['Give the case a name.', 'Write the input the agent is asked.']);
    draft.name = 'Leave';
    draft.input = 'x'.repeat(101);
    expect(draftProblems(draft, 100)).toEqual(['The input is longer than 100 characters.']);
    draft.input = '  How many days?  ';
    draft.notes = '  ';
    expect(draftToInput(draft)).toEqual({
      name: 'Leave',
      input: 'How many days?',
      notes: null,
      assertions: [{ type: 'status_is', status: 'succeeded' }],
      source: 'manual',
    });
  });
});

describe('results', () => {
  const evaluation = (passed: number, failed: number): Evaluation =>
    ({ passed: failed === 0, passed_count: passed, failed_count: failed }) as Evaluation;

  it('summarises a verdict', () => {
    expect(resultSummary(null)).toEqual({ label: 'Not evaluated', tone: 'default' });
    expect(resultSummary(evaluation(3, 0))).toEqual({ label: 'Passed 3/3', tone: 'ok' });
    expect(resultSummary(evaluation(2, 1))).toEqual({ label: 'Failed 1/3', tone: 'err' });
  });

  it('counts run-all progress', () => {
    const counts = progressCounts(
      {
        a: { state: 'done', runId: 'r1', evaluation: evaluation(1, 0) },
        b: { state: 'error', message: 'quota' },
        c: { state: 'running', runId: 'r3', status: 'queued' },
      },
      ['a', 'b', 'c', 'd'],
    );
    expect(counts).toEqual({ done: 2, passed: 1, failed: 0, errors: 1, total: 4, current: 3 });
  });
});

describe('compare', () => {
  const trace = (over: Partial<Run>, events: RunTrace['events'] = []): RunTrace => ({
    run: {
      status: 'succeeded',
      version: 1,
      model: 'm',
      dry_run: false,
      duration_ms: 1500,
      usage: { total_tokens: 100, prompt_tokens: 90, completion_tokens: 10, model_calls: 2, measured: true },
      citations: [],
      error: null,
      ...over,
    } as Run,
    events,
  });

  it('shows the facts of two runs side by side and flags differences', () => {
    const rows = compareRuns(
      trace({}),
      trace({ version: 2, usage: null, citations: [{ n: 1, title: 'a.md', cited: true }] as Run['citations'] }, [
        { seq: 1, type: 'tool_call', at: '', data: { call_id: 'c', tool: 'knowledge_search' } },
        { seq: 2, type: 'tool_result', at: '', data: { call_id: 'c', ok: true } },
      ]),
    );
    const byLabel = Object.fromEntries(rows.map((r) => [r.label, r]));
    expect(byLabel.Version).toMatchObject({ a: 'v1', b: 'v2', differs: true });
    expect(byLabel.Status.differs).toBe(false);
    expect(byLabel.Tokens.b).toBe('not measured');
    expect(byLabel['Model calls'].b).toBe('not measured');
    expect(byLabel['Tool calls']).toMatchObject({ a: 'none', b: 'knowledge_search (ok)' });
    expect(byLabel.Citations.b).toBe('[1] a.md');
  });
});
