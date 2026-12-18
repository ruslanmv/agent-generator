// Deterministic automatic layout, node sizes and edge geometry.
//
// Tasks flow left to right by dependency depth (Input first, Output last). Agents sit in a
// band below the steps they perform, tools in a band below the agents that use them, and the
// project model above Input. The same spec always gives the same layout. Positions the user
// sets by dragging override it on this device only.

import type { Spec } from '@/api/types';
import { nodeKey, type Graph, type GraphEdge, type GraphNode, type NodeKind, type Point, type Positions, type Size } from './types';

export const NODE_SIZE: Record<NodeKind, Size> = {
  input: { w: 120, h: 44 },
  output: { w: 120, h: 44 },
  task: { w: 224, h: 88 },
  agent: { w: 208, h: 76 },
  tool: { w: 192, h: 68 },
  model: { w: 208, h: 64 },
};

const GAP_X = 72; // between task columns
const GAP_Y = 28; // between tasks in one column
const BAND_GAP = 96; // between the task, agent and tool bands
const SIBLING_GAP = 28; // between neighbours in the agent and tool bands

const center = (p: Point, s: Size): number => p.x + s.w / 2;

/** Longest prerequisite chain above each task (roots are 0). Cycles are cut, not followed. */
export function taskDepths(spec: Spec, extraRoots: readonly string[] = []): Map<string, number> {
  const deps = new Map<string, string[]>();
  for (const task of spec.tasks ?? []) if (!deps.has(task.id)) deps.set(task.id, task.depends_on ?? []);
  for (const id of extraRoots) if (!deps.has(id)) deps.set(id, []);
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const visit = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id) || !deps.has(id)) return -1; // cycle or unknown: contributes nothing
    visiting.add(id);
    let d = 0;
    for (const dep of deps.get(id) ?? []) d = Math.max(d, visit(dep) + 1);
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  for (const id of deps.keys()) visit(id);
  return depth;
}

/** Place items left to right near their desired x without overlapping. */
function sweep(items: { key: string; desired: number; order: number; w: number }[], gap: number, minX: number): Map<string, number> {
  const sorted = [...items].sort((a, b) => a.desired - b.desired || a.order - b.order);
  const xs = new Map<string, number>();
  let next = minX;
  for (const item of sorted) {
    const x = Math.max(Number.isFinite(item.desired) ? item.desired : next, next);
    xs.set(item.key, Math.round(x));
    next = x + item.w + gap;
  }
  return xs;
}

export function autoLayout(spec: Spec, graph: Graph): Positions {
  const positions: Positions = {};
  const byKind = (kind: NodeKind) => graph.nodes.filter((n) => n.kind === kind);
  const taskNodes = byKind('task');
  const missingTasks = taskNodes.filter((n) => n.missing).map((n) => n.ref);
  const depths = taskDepths(spec, missingTasks);

  // Task band: one column per depth, tasks in spec order within a column.
  const columns = new Map<number, GraphNode[]>();
  for (const node of taskNodes) {
    const d = Math.max(0, depths.get(node.ref) ?? 0);
    columns.set(d, [...(columns.get(d) ?? []), node]);
  }
  const maxDepth = Math.max(-1, ...columns.keys());
  const maxRows = Math.max(1, ...[...columns.values()].map((c) => c.length));
  const T = NODE_SIZE.task;
  const bandH = maxRows * (T.h + GAP_Y) - GAP_Y;
  const firstColumn = NODE_SIZE.input.w + GAP_X;
  for (const [d, nodes] of columns) {
    const colH = nodes.length * (T.h + GAP_Y) - GAP_Y;
    const top = (bandH - colH) / 2;
    nodes.forEach((node, row) => {
      positions[node.key] = { x: firstColumn + d * (T.w + GAP_X), y: Math.round(top + row * (T.h + GAP_Y)) };
    });
  }
  const terminalY = Math.round((bandH - NODE_SIZE.input.h) / 2);
  positions[nodeKey.input] = { x: 0, y: terminalY };
  positions[nodeKey.output] = { x: firstColumn + (maxDepth + 1) * (T.w + GAP_X), y: terminalY };
  positions[nodeKey.model] = { x: 0, y: -(NODE_SIZE.model.h + BAND_GAP / 2) };

  // Agent band: under the steps each agent performs.
  const agentY = bandH + BAND_GAP;
  const agentNodes = byKind('agent');
  const performs = graph.edges.filter((e) => e.kind === 'performs');
  const agentX = sweep(
    agentNodes.map((node, order) => {
      const xs = performs
        .filter((e) => e.from === node.key && positions[e.to])
        .map((e) => center(positions[e.to], T));
      const desired = xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length - NODE_SIZE.agent.w / 2 : Infinity;
      return { key: node.key, desired, order, w: NODE_SIZE.agent.w };
    }),
    SIBLING_GAP,
    firstColumn,
  );
  for (const node of agentNodes) positions[node.key] = { x: agentX.get(node.key) ?? firstColumn, y: agentY };

  // Tool band: under the agents that use each tool.
  const toolY = agentY + NODE_SIZE.agent.h + BAND_GAP;
  const toolNodes = byKind('tool');
  const uses = graph.edges.filter((e) => e.kind === 'uses');
  const toolX = sweep(
    toolNodes.map((node, order) => {
      const xs = uses
        .filter((e) => e.to === node.key && positions[e.from])
        .map((e) => center(positions[e.from], NODE_SIZE.agent));
      const desired = xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length - NODE_SIZE.tool.w / 2 : Infinity;
      return { key: node.key, desired, order, w: NODE_SIZE.tool.w };
    }),
    SIBLING_GAP,
    firstColumn,
  );
  for (const node of toolNodes) positions[node.key] = { x: toolX.get(node.key) ?? firstColumn, y: toolY };
  return positions;
}

/** Stored positions where they exist, the automatic layout elsewhere. */
export function resolvePositions(graph: Graph, auto: Positions, stored: Positions): Positions {
  const out: Positions = {};
  for (const node of graph.nodes) out[node.key] = stored[node.key] ?? auto[node.key] ?? { x: 0, y: 0 };
  return out;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function graphBounds(graph: Graph, positions: Positions): Bounds | null {
  if (graph.nodes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of graph.nodes) {
    const p = positions[node.key];
    if (!p) continue;
    const s = NODE_SIZE[node.kind];
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + s.w);
    maxY = Math.max(maxY, p.y + s.h);
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

export interface EdgeGeometry {
  d: string;
  /** Midpoint, for a label or hit target. */
  mid: Point;
}

/**
 * A cubic Bézier between two nodes. Flow edges (start/depends/finish) leave the right side
 * and enter the left side; performs/uses edges run vertically between bands.
 */
export function edgeGeometry(edge: GraphEdge, from: { p: Point; s: Size }, to: { p: Point; s: Size }): EdgeGeometry {
  const horizontal = edge.kind === 'start' || edge.kind === 'depends' || edge.kind === 'finish';
  let x1: number;
  let y1: number;
  let x2: number;
  let y2: number;
  let c1: Point;
  let c2: Point;
  if (horizontal) {
    x1 = from.p.x + from.s.w;
    y1 = from.p.y + from.s.h / 2;
    x2 = to.p.x;
    y2 = to.p.y + to.s.h / 2;
    const dx = Math.max(48, Math.abs(x2 - x1) / 2);
    c1 = { x: x1 + dx, y: y1 };
    c2 = { x: x2 - dx, y: y2 };
  } else {
    const downward = to.p.y >= from.p.y + from.s.h / 2;
    x1 = from.p.x + from.s.w / 2;
    x2 = to.p.x + to.s.w / 2;
    y1 = downward ? from.p.y + from.s.h : from.p.y;
    y2 = downward ? to.p.y : to.p.y + to.s.h;
    const dy = Math.max(40, Math.abs(y2 - y1) / 2) * (downward ? 1 : -1);
    c1 = { x: x1, y: y1 + dy };
    c2 = { x: x2, y: y2 - dy };
  }
  const r = (n: number) => Math.round(n * 10) / 10;
  const mid = {
    x: r(0.125 * x1 + 0.375 * c1.x + 0.375 * c2.x + 0.125 * x2),
    y: r(0.125 * y1 + 0.375 * c1.y + 0.375 * c2.y + 0.125 * y2),
  };
  return { d: `M ${r(x1)} ${r(y1)} C ${r(c1.x)} ${r(c1.y)}, ${r(c2.x)} ${r(c2.y)}, ${r(x2)} ${r(y2)}`, mid };
}
