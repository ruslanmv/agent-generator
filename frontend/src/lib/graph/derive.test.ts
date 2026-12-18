import { describe, expect, it } from 'vitest';
import { deriveGraph, edgeKey, incidentEdges, stepNumbers } from './derive';
import { testSpec } from './graph.testkit';

describe('deriveGraph', () => {
  it('derives input → tasks → output, agents, tools and the model from the spec', () => {
    const g = deriveGraph(testSpec());
    expect(g.nodes.map((n) => n.key)).toEqual([
      'input',
      'task:research',
      'task:write',
      'task:review',
      'output',
      'agent:researcher',
      'agent:writer',
      'tool:web_search',
      'model',
    ]);
    expect(g.nodes.every((n) => !n.missing)).toBe(true);
    const keys = g.edges.map((e) => e.key);
    expect(keys).toContain(edgeKey('start', 'input', 'task:research'));
    expect(keys).toContain(edgeKey('depends', 'task:research', 'task:write'));
    expect(keys).toContain(edgeKey('depends', 'task:write', 'task:review'));
    expect(keys).toContain(edgeKey('finish', 'task:review', 'output'));
    expect(keys).toContain(edgeKey('performs', 'agent:writer', 'task:review'));
    expect(keys).toContain(edgeKey('uses', 'agent:researcher', 'tool:web_search'));
    // Only roots start from the input, only leaves finish at the output.
    expect(g.edges.filter((e) => e.kind === 'start')).toHaveLength(1);
    expect(g.edges.filter((e) => e.kind === 'finish')).toHaveLength(1);
  });

  it('connects every root and every leaf of parallel branches', () => {
    const spec = testSpec();
    spec.tasks = [
      { id: 'a', description: 'A', agent_id: 'researcher', expected_output: 'x', depends_on: [] },
      { id: 'b', description: 'B', agent_id: 'researcher', expected_output: 'x', depends_on: [] },
      { id: 'c', description: 'C', agent_id: 'writer', expected_output: 'x', depends_on: ['a', 'b'] },
      { id: 'd', description: 'D', agent_id: 'writer', expected_output: 'x', depends_on: ['a'] },
    ];
    const g = deriveGraph(spec);
    expect(g.edges.filter((e) => e.kind === 'start').map((e) => e.to)).toEqual(['task:a', 'task:b']);
    expect(g.edges.filter((e) => e.kind === 'finish').map((e) => e.from)).toEqual(['task:c', 'task:d']);
  });

  it('shows dangling references as missing nodes', () => {
    const spec = testSpec();
    spec.tasks[1] = { ...spec.tasks[1], agent_id: 'ghost', depends_on: ['nowhere'] };
    spec.agents[1] = { ...spec.agents[1], tools: ['lost_tool'] };
    const g = deriveGraph(spec);
    const missing = g.nodes.filter((n) => n.missing).map((n) => n.key);
    expect(missing).toEqual(['task:nowhere', 'agent:ghost', 'tool:lost_tool']);
  });

  it('does not duplicate nodes or edges for repeated ids', () => {
    const spec = testSpec();
    spec.tasks[1] = { ...spec.tasks[1], depends_on: ['research', 'research'] };
    const g = deriveGraph(spec);
    expect(g.edges.filter((e) => e.kind === 'depends' && e.to === 'task:write')).toHaveLength(1);
    expect(new Set(g.nodes.map((n) => n.key)).size).toBe(g.nodes.length);
  });

  it('numbers steps in spec order and lists incident edges', () => {
    const spec = testSpec();
    expect([...stepNumbers(spec)]).toEqual([
      ['research', 1],
      ['write', 2],
      ['review', 3],
    ]);
    const { incoming, outgoing } = incidentEdges(deriveGraph(spec), 'task:write');
    expect(incoming.map((e) => e.kind).sort()).toEqual(['depends', 'performs']);
    expect(outgoing.map((e) => e.to)).toEqual(['task:review']);
  });
});
