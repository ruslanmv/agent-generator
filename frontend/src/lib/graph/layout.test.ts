import { describe, expect, it } from 'vitest';
import { deriveGraph } from './derive';
import { testSpec } from './graph.testkit';
import { autoLayout, edgeGeometry, graphBounds, NODE_SIZE, resolvePositions, taskDepths } from './layout';
import { fitView, openingView, revealRect, toWorld, zoomAt, MAX_ZOOM, MIN_ZOOM, READABLE_ZOOM } from './viewport';
import type { GraphEdge, Positions } from './types';

const overlaps = (positions: Positions, a: string, b: string, w: number, h: number) => {
  const p = positions[a];
  const q = positions[b];
  return p.x < q.x + w && q.x < p.x + w && p.y < q.y + h && q.y < p.y + h;
};

describe('layout', () => {
  it('computes dependency depth and survives a cycle', () => {
    const spec = testSpec();
    expect([...taskDepths(spec)]).toEqual([
      ['research', 0],
      ['write', 1],
      ['review', 2],
    ]);
    spec.tasks[0] = { ...spec.tasks[0], depends_on: ['review'] };
    const depths = taskDepths(spec);
    expect(depths.size).toBe(3); // no infinite recursion
  });

  it('is deterministic and flows left to right by depth', () => {
    const spec = testSpec();
    const g = deriveGraph(spec);
    const a = autoLayout(spec, g);
    expect(autoLayout(spec, deriveGraph(spec))).toEqual(a);
    expect(a.input.x).toBeLessThan(a['task:research'].x);
    expect(a['task:research'].x).toBeLessThan(a['task:write'].x);
    expect(a['task:write'].x).toBeLessThan(a['task:review'].x);
    expect(a['task:review'].x).toBeLessThan(a.output.x);
    // bands: tasks above agents above tools
    expect(a['agent:researcher'].y).toBeGreaterThan(a['task:research'].y);
    expect(a['tool:web_search'].y).toBeGreaterThan(a['agent:researcher'].y);
  });

  it('keeps parallel tasks and band neighbours apart', () => {
    const spec = testSpec();
    spec.tasks = [
      { id: 'a', description: 'A', agent_id: 'researcher', expected_output: 'x', depends_on: [] },
      { id: 'b', description: 'B', agent_id: 'writer', expected_output: 'x', depends_on: [] },
    ];
    spec.agents.push({ id: 'third', role: 'Third', goal: '', backstory: '', tools: [], llm_override: null });
    const g = deriveGraph(spec);
    const p = autoLayout(spec, g);
    expect(p['task:a'].x).toBe(p['task:b'].x);
    expect(overlaps(p, 'task:a', 'task:b', NODE_SIZE.task.w, NODE_SIZE.task.h)).toBe(false);
    expect(overlaps(p, 'agent:researcher', 'agent:writer', NODE_SIZE.agent.w, NODE_SIZE.agent.h)).toBe(false);
    expect(overlaps(p, 'agent:writer', 'agent:third', NODE_SIZE.agent.w, NODE_SIZE.agent.h)).toBe(false);
  });

  it('prefers stored positions and fills the rest automatically', () => {
    const spec = testSpec();
    const g = deriveGraph(spec);
    const auto = autoLayout(spec, g);
    const resolved = resolvePositions(g, auto, { 'task:write': { x: 999, y: 7 }, 'task:gone': { x: 1, y: 1 } });
    expect(resolved['task:write']).toEqual({ x: 999, y: 7 });
    expect(resolved['task:research']).toEqual(auto['task:research']);
    expect('task:gone' in resolved).toBe(false);
  });

  it('measures bounds and draws edges between node sides', () => {
    const spec = testSpec();
    const g = deriveGraph(spec);
    const p = autoLayout(spec, g);
    const b = graphBounds(g, p)!;
    expect(b.minY).toBe(p.model.y);
    expect(b.maxX).toBe(p.output.x + NODE_SIZE.output.w);
    const edge: GraphEdge = { key: 'k', kind: 'depends', from: 'task:research', to: 'task:write' };
    const geo = edgeGeometry(edge, { p: p['task:research'], s: NODE_SIZE.task }, { p: p['task:write'], s: NODE_SIZE.task });
    expect(geo.d.startsWith(`M ${p['task:research'].x + NODE_SIZE.task.w} `)).toBe(true);
    const uses: GraphEdge = { key: 'u', kind: 'uses', from: 'agent:researcher', to: 'tool:web_search' };
    const down = edgeGeometry(uses, { p: p['agent:researcher'], s: NODE_SIZE.agent }, { p: p['tool:web_search'], s: NODE_SIZE.tool });
    expect(down.d.startsWith(`M ${p['agent:researcher'].x + NODE_SIZE.agent.w / 2} ${p['agent:researcher'].y + NODE_SIZE.agent.h}`)).toBe(true);
  });
});

describe('viewport', () => {
  it('zooms around a fixed point within limits', () => {
    const v = zoomAt({ x: 0, y: 0, k: 1 }, 2, { x: 100, y: 50 });
    expect(v.k).toBe(2);
    expect(toWorld(v, { x: 100, y: 50 })).toEqual({ x: 100, y: 50 });
    expect(zoomAt({ x: 0, y: 0, k: MAX_ZOOM }, 2, { x: 0, y: 0 }).k).toBe(MAX_ZOOM);
    expect(zoomAt({ x: 0, y: 0, k: MIN_ZOOM }, 0.1, { x: 0, y: 0 }).k).toBe(MIN_ZOOM);
  });

  it('fits bounds inside the canvas and centres them', () => {
    const v = fitView({ minX: 0, minY: 0, maxX: 1000, maxY: 500 }, 600, 400, 50);
    expect(v.k).toBe(0.5);
    expect(v.x).toBe(50);
    expect(v.y).toBe(75);
    expect(fitView(null, 600, 400).k).toBe(1);
  });

  it('opens at a readable zoom, anchored where the pipeline starts', () => {
    // Fits at 0.5, which is unreadable: open at the readable zoom from the top-left.
    const big = openingView({ minX: 0, minY: 0, maxX: 1000, maxY: 500 }, 600, 400, 50);
    expect(big).toEqual({ k: READABLE_ZOOM, x: 50, y: 50 });
    // A graph that fits readably is simply fitted.
    const small = { minX: 0, minY: 0, maxX: 400, maxY: 200 };
    expect(openingView(small, 600, 400, 50)).toEqual(fitView(small, 600, 400, 50));
  });

  it('pans just enough to reveal a rectangle', () => {
    const view = { x: 0, y: 0, k: 1 };
    expect(revealRect(view, { minX: 30, minY: 30, maxX: 70, maxY: 70 }, 400, 300)).toBe(view);
    const moved = revealRect(view, { minX: 500, minY: 10, maxX: 600, maxY: 50 }, 400, 300);
    expect(moved.x).toBe(400 - 24 - 600);
  });
});
