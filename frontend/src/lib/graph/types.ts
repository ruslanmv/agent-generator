// The Pipeline graph: a view of one specification (ProjectSpec), never a second source of
// truth. Every node and edge is derived from the spec; edits change the spec and the graph
// is derived again. Node positions are layout only — they live on this device and are never
// part of the spec or its hash.

export type NodeKind = 'input' | 'output' | 'task' | 'agent' | 'tool' | 'model';

export interface GraphNode {
  /** Stable key in the graph: `task:<id>`, `agent:<id>`, `tool:<id>`, `model`, `input`, `output`. */
  key: string;
  kind: NodeKind;
  /** The spec id this node stands for (empty for input/output/model). */
  ref: string;
  /** Referenced by the spec but not defined in it (a dangling reference). */
  missing: boolean;
}

/**
 * - `start`: input → a task with no prerequisites (derived, not stored)
 * - `depends`: prerequisite task → task (`task.depends_on`)
 * - `finish`: a task nothing depends on → output (derived, not stored)
 * - `performs`: agent → task (`task.agent_id`)
 * - `uses`: agent → tool (`agent.tools`)
 */
export type EdgeKind = 'start' | 'depends' | 'finish' | 'performs' | 'uses';

export interface GraphEdge {
  key: string;
  kind: EdgeKind;
  from: string;
  to: string;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface Point {
  x: number;
  y: number;
}

export type Positions = Record<string, Point>;

export interface Size {
  w: number;
  h: number;
}

export const nodeKey = {
  task: (id: string) => `task:${id}`,
  agent: (id: string) => `agent:${id}`,
  tool: (id: string) => `tool:${id}`,
  model: 'model',
  input: 'input',
  output: 'output',
} as const;

/** Split a node key into its kind and spec id. */
export function parseNodeKey(key: string): { kind: NodeKind; ref: string } {
  if (key === 'model' || key === 'input' || key === 'output') return { kind: key, ref: '' };
  const at = key.indexOf(':');
  const kind = key.slice(0, at) as NodeKind;
  return { kind, ref: key.slice(at + 1) };
}

/** What is selected on the canvas or in the list. */
export type Selection = { type: 'node'; key: string } | { type: 'edge'; key: string } | null;
