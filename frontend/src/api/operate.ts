// Operate: Run console, Test Lab and History calls, typed from the generated schema.
//
// Kept apart from endpoints.ts so the operate screens can evolve without touching the
// shared module. Every call returns what the server sent; nothing is filled in here.

import { request } from './client';
import type { components } from './schema';
import type { Run, RunEvent, RunEvents, RunStatus } from './types';

type S = components['schemas'];

export type RunOptions = S['RunOptions'];
export type TestCase = S['TestCaseOut'];
export type TestCaseInput = S['TestCaseIn'];
export type TestCasePatch = S['TestCasePatch'];
export type Evaluation = S['EvaluationOut'];
export type AssertionResult = S['AssertionResultOut'];
export type Suggestion = S['SuggestionOut'];
export type Assertion = TestCase['assertions'][number];
export type AssertionType = Assertion['type'];
export type RunKind = 'run' | 'chat' | 'api' | 'test';

/** A run and its full event list, exactly as the API served them. */
export interface RunTrace {
  run: Run;
  events: RunEvent[];
}

export interface RunQuery {
  agentId?: string;
  status?: RunStatus;
  active?: boolean;
  kind?: RunKind;
  /** Text in the input or output (server-side, at most 200 characters). */
  q?: string;
  /** ISO date or date-time (inclusive). */
  since?: string;
  /** ISO date-time (exclusive) or date (that whole day). */
  until?: string;
  version?: number;
  limit?: number;
  offset?: number;
}

const v1 = '/api/v1';
const enc = encodeURIComponent;
const EVENTS_PAGE = 1000;
/** Safety stop for a runaway event list (the server bounds runs long before this). */
const MAX_EVENT_PAGES = 100;

export const operate = {
  listRuns: (query: RunQuery = {}) =>
    request<Run[]>(`${v1}/runs`, {
      query: {
        agent_id: query.agentId,
        status: query.status,
        active: query.active ? 'true' : undefined,
        kind: query.kind,
        q: query.q?.trim() || undefined,
        since: query.since,
        until: query.until,
        version: query.version,
        limit: query.limit ?? 50,
        offset: query.offset,
      },
    }),

  startRun: (agentId: string, input: string, options: Partial<RunOptions> = {}) =>
    request<Run>(`${v1}/agents/${enc(agentId)}/runs`, {
      body: {
        input,
        expected_version: options.expected_version ?? null,
        version: options.version ?? null,
        dry_run: options.dry_run ?? false,
      },
    }),

  chat: (agentId: string, message: string, conversationId: string | null, expectedVersion?: number | null) =>
    request<Run>(`${v1}/agents/${enc(agentId)}/chat`, {
      body: { message, conversation_id: conversationId, expected_version: expectedVersion ?? null },
    }),

  /** Every event of a run, following the server's pages until it reports the end. */
  allEvents: async (runId: string): Promise<RunEvent[]> => {
    const all: RunEvent[] = [];
    let after = 0;
    for (let page = 0; page < MAX_EVENT_PAGES; page += 1) {
      const chunk = await request<RunEvents>(`${v1}/runs/${enc(runId)}/events`, {
        query: { after, limit: EVENTS_PAGE },
      });
      all.push(...chunk.events);
      if (chunk.events.length < EVENTS_PAGE) break;
      after = chunk.events[chunk.events.length - 1].seq;
    }
    return all;
  },

  /** The run record and all of its events, unmodified (used for "Download trace"). */
  trace: async (runId: string): Promise<RunTrace> => {
    const [run, events] = await Promise.all([
      request<Run>(`${v1}/runs/${enc(runId)}`),
      operate.allEvents(runId),
    ]);
    return { run, events };
  },
};

export const testCases = {
  list: (agentId: string) => request<TestCase[]>(`${v1}/agents/${enc(agentId)}/test-cases`),
  create: (agentId: string, body: TestCaseInput) =>
    request<TestCase>(`${v1}/agents/${enc(agentId)}/test-cases`, { body }),
  update: (agentId: string, caseId: string, body: TestCasePatch) =>
    request<TestCase>(`${v1}/agents/${enc(agentId)}/test-cases/${enc(caseId)}`, { method: 'PATCH', body }),
  remove: (agentId: string, caseId: string) =>
    request<void>(`${v1}/agents/${enc(agentId)}/test-cases/${enc(caseId)}`, { method: 'DELETE' }),
  suggestions: (agentId: string) =>
    request<Suggestion[]>(`${v1}/agents/${enc(agentId)}/test-cases/suggestions`),
  run: (agentId: string, caseId: string, options: Partial<RunOptions> = {}) =>
    request<Run>(`${v1}/agents/${enc(agentId)}/test-cases/${enc(caseId)}/runs`, {
      body: {
        expected_version: options.expected_version ?? null,
        version: options.version ?? null,
        dry_run: options.dry_run ?? false,
      },
    }),
  evaluate: (agentId: string, caseId: string, runId: string) =>
    request<Evaluation>(`${v1}/agents/${enc(agentId)}/test-cases/${enc(caseId)}/evaluate`, {
      body: { run_id: runId },
    }),
};
