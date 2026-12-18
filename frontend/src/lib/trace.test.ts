// Unit tests for reading run events. The event lists below are hand-written test inputs in
// the runtime's event vocabulary (agent_runtime/events.py); they are not product data.

import { describe, expect, it } from 'vitest';
import type { Run, RunEvent } from '@/api/types';
import {
  buildTrace,
  consoleLines,
  nodeMillis,
  offsetLabel,
  firstEventTime,
  taskStates,
  tokensLabel,
  toolUses,
  traceDocument,
  traceFilename,
  withoutModelTurns,
  branchIds,
  latestUsage,
  toolNamer,
  writingTools,
} from './trace';

let seq = 0;
const ev = (type: string, data: Record<string, unknown>, at = `2026-12-18T10:00:0${Math.min(seq, 9)}.000Z`): RunEvent => {
  seq += 1;
  return { seq, type, at, data };
};

function toolRun(): RunEvent[] {
  seq = 0;
  return [
    ev('status', { status: 'queued' }, '2026-12-18T10:00:00.000Z'),
    ev('status', { status: 'running' }, '2026-12-18T10:00:00.500Z'),
    ev('task_started', { task_id: 'answer', agent_id: 'a', role: 'Assistant', description: 'Answer' }, '2026-12-18T10:00:01.000Z'),
    ev('model_call', { task_id: 'answer', step: 1, model: 'm' }, '2026-12-18T10:00:01.000Z'),
    ev('usage', { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, model_calls: 1, measured: true }, '2026-12-18T10:00:01.400Z'),
    ev('tool_call', { task_id: 'answer', call_id: 'c1', tool: 'knowledge_search', arguments: { query: 'leave' } }, '2026-12-18T10:00:01.400Z'),
    ev('tool_result', { task_id: 'answer', call_id: 'c1', tool: 'knowledge_search', ok: true, outcome: 'ok', output: '[1] text', sources: [{}, {}] }, '2026-12-18T10:00:01.600Z'),
    ev('model_call', { task_id: 'answer', step: 2, model: 'm' }, '2026-12-18T10:00:01.600Z'),
    ev('token', { task_id: 'answer', text: 'Hello' }, '2026-12-18T10:00:01.800Z'),
    ev('message', { task_id: 'answer', content: 'Hello [1]' }, '2026-12-18T10:00:02.000Z'),
    ev('task_finished', { task_id: 'answer', output: 'Hello [1]' }, '2026-12-18T10:00:02.000Z'),
    ev('result', { output: 'Hello [1]', citations: [{ n: 1 }] }, '2026-12-18T10:00:02.200Z'),
    ev('status', { status: 'succeeded' }, '2026-12-18T10:00:02.200Z'),
  ];
}

describe('trace tree', () => {
  it('nests model turns under tasks and tool calls under the turn that asked for them', () => {
    const tree = buildTrace(toolRun());
    expect(tree.map((n) => n.kind)).toEqual(['task', 'result']);
    const [task] = tree;
    expect(task.status).toBe('ok');
    expect(task.label).toBe('Assistant · Answer');
    expect(task.children.map((n) => n.label)).toEqual(['Model call 1 · m', 'Model call 2 · m']);
    const [first, second] = task.children;
    expect(first.children.map((n) => [n.kind, n.label, n.status])).toEqual([['tool', 'knowledge_search', 'ok']]);
    expect(nodeMillis(first)).toBe(400); // model_call → tool_call
    expect(nodeMillis(first.children[0])).toBe(200); // tool_call → tool_result
    expect(nodeMillis(second)).toBe(400); // model_call → message
    expect(nodeMillis(task)).toBe(1000);
  });

  it('puts approvals under their tool call and records the decision', () => {
    seq = 0;
    const events = [
      ev('task_started', { task_id: 't', role: 'Support', description: 'Help' }),
      ev('model_call', { task_id: 't', step: 1, model: 'm' }),
      ev('tool_call', { task_id: 't', call_id: 'c1', tool: 'escalate', arguments: {} }),
      ev('approval_request', { approval_id: 'a1', task_id: 't', tool: 'escalate', arguments: {} }),
      ev('approval_decision', { approval_id: 'a1', approved: false, reason: 'no' }),
      ev('tool_result', { task_id: 't', call_id: 'c1', tool: 'escalate', ok: false, outcome: 'denied', output: 'Not allowed' }),
    ];
    const tool = buildTrace(events)[0].children[0].children[0];
    expect(tool.status).toBe('denied');
    expect(tool.children[0]).toMatchObject({ kind: 'approval', status: 'denied', label: 'Approval for escalate · declined' });
  });

  it('marks dry-run refusals as blocked and keeps errors at the top level', () => {
    seq = 0;
    const events = [
      ev('task_started', { task_id: 't', role: 'R', description: 'D' }),
      ev('tool_call', { task_id: 't', call_id: 'c', tool: 'escalate', arguments: {} }),
      ev('tool_result', { task_id: 't', call_id: 'c', tool: 'escalate', ok: false, outcome: 'blocked_dry_run', output: 'Blocked' }),
      ev('error', { code: 'provider_timeout', message: 'Timed out' }),
    ];
    const tree = buildTrace(events);
    expect(tree[0].children[0].status).toBe('blocked');
    expect(tree[1]).toMatchObject({ kind: 'error', label: 'provider_timeout: Timed out', status: 'failed' });
  });
});

describe('task states', () => {
  it('follows tasks through to the end of the run', () => {
    expect(taskStates(toolRun())).toEqual({
      answer: { status: 'done', startedAt: '2026-12-18T10:00:01.000Z', finishedAt: '2026-12-18T10:00:02.000Z' },
    });
  });

  it('shares a failed or cancelled ending with the task that was running', () => {
    seq = 0;
    const running = [ev('task_started', { task_id: 'a' }), ev('task_started', { task_id: 'b' }), ev('task_finished', { task_id: 'a' })];
    expect(taskStates(running).b.status).toBe('running');
    expect(taskStates([...running, ev('status', { status: 'waiting_for_approval' })]).b.status).toBe('waiting');
    expect(taskStates([...running, ev('status', { status: 'failed' })]).b.status).toBe('failed');
    expect(taskStates(running, 'cancelled').b.status).toBe('cancelled');
    expect(taskStates(running, 'cancelled').a.status).toBe('done');
  });
});

describe('console lines', () => {
  it('describes each event in plain language and hides model detail outside Developer mode', () => {
    const lines = consoleLines(toolRun(), (id) => (id === 'knowledge_search' ? 'Search documents' : id));
    const texts = lines.map((l) => l.text);
    expect(texts).toContain('Calls Search documents');
    expect(texts).toContain('Search documents returned a result · 2 sources');
    expect(texts).toContain('Result ready · 1 source');
    expect(lines.find((l) => l.type === 'usage')?.developerOnly).toBe(true);
    expect(lines.find((l) => l.type === 'model_call')?.developerOnly).toBe(true);
    expect(lines.some((l) => l.type === 'token')).toBe(false);
  });

  it('offers a decision on approval requests and reports refusals honestly', () => {
    seq = 0;
    const lines = consoleLines([
      ev('approval_request', { approval_id: 'a1', tool: 'escalate', arguments: { summary: 's' } }),
      ev('tool_result', { call_id: 'c', tool: 'escalate', ok: false, outcome: 'blocked_dry_run', output: 'x' }),
      ev('usage', { total_tokens: null, measured: false }),
      ev('status', { status: 'failed', code: 'worker_lost', message: 'Gone' }),
    ]);
    expect(lines[0]).toMatchObject({ approvalId: 'a1', tone: 'warn' });
    expect(lines[1]).toMatchObject({ text: 'escalate was blocked (dry run: nothing was sent)', group: 'problems' });
    expect(lines[2].text).toBe('Token usage not reported by the provider');
    expect(lines[3]).toMatchObject({ text: 'Failed · worker_lost: Gone', tone: 'err' });
  });

  it('measures offsets from the first event', () => {
    const events = toolRun();
    const origin = firstEventTime(events);
    expect(offsetLabel(events[2].at, origin)).toBe('+1.000 s');
    expect(offsetLabel('', origin)).toBe('');
  });
});

describe('usage and export', () => {
  const run = { id: '0123456789abcdef', agent_name: 'HR Helper!', usage: null } as unknown as Run;

  it('says "not measured" instead of inventing token counts', () => {
    expect(tokensLabel(run)).toBe('not measured');
    expect(tokensLabel({ usage: { total_tokens: null, measured: false } } as unknown as Run)).toBe('not measured');
    expect(tokensLabel({ usage: { total_tokens: 1200, prompt_tokens: 1000, completion_tokens: 200, measured: true } } as unknown as Run)).toBe(
      `${(1200).toLocaleString()} (${(1000).toLocaleString()} in · 200 out)`,
    );
  });

  it('exports exactly the run and events it was given', () => {
    const events = toolRun();
    const parsed = JSON.parse(traceDocument(run, events));
    expect(Object.keys(parsed)).toEqual(['run', 'events']);
    expect(parsed.run).toEqual(run);
    expect(parsed.events).toEqual(events);
    expect(traceFilename(run)).toBe('hr-helper-run-01234567.trace.json');
  });

  it('lists tool calls with their outcomes', () => {
    seq = 0;
    expect(
      toolUses([
        ev('tool_call', { call_id: 'a', tool: 'x' }),
        ev('tool_result', { call_id: 'a', tool: 'x', ok: false, outcome: 'denied' }),
        ev('tool_call', { call_id: 'b', tool: 'y' }),
      ]).map((u) => [u.tool, u.outcome]),
    ).toEqual([
      ['x', 'denied'],
      ['y', 'pending'],
    ]);
  });
});

describe('simple trace', () => {
  it('lifts tool calls out of model turns and lists the branches', () => {
    const simple = withoutModelTurns(buildTrace(toolRun()));
    expect(simple[0].children.map((n) => [n.kind, n.label])).toEqual([['tool', 'knowledge_search']]);
    expect(branchIds(buildTrace(toolRun()))).toEqual([expect.stringMatching(/^task:answer:/), 'model:4']);
  });
});

describe('live usage', () => {
  it('reads the latest usage event and nothing else', () => {
    expect(latestUsage([])).toBeNull();
    expect(latestUsage(toolRun())).toEqual({ prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, model_calls: 1, measured: true });
  });
});

describe('tools of a specification', () => {
  const catalog = [
    { name: 'knowledge_search', title: 'Search documents', writes: false },
    { name: 'send_webhook', title: 'Send a webhook', writes: true },
  ];
  const spec = { tools: [{ id: 'search', template: 'knowledge_search' }, { id: 'notify', template: 'send_webhook' }] };

  it('names tools by their catalogue title and finds the ones a dry run blocks', () => {
    const name = toolNamer(catalog, spec);
    expect([name('search'), name('notify'), name('send_webhook'), name('mystery')]).toEqual([
      'Search documents',
      'Send a webhook',
      'Send a webhook',
      'mystery',
    ]);
    expect(writingTools(catalog, spec)).toEqual(['notify']);
    expect(writingTools(catalog, { tools: [] })).toEqual([]);
    expect(writingTools(catalog, null)).toEqual([]);
  });
});
