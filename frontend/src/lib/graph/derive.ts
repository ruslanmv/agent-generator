// Derive the Pipeline graph from a specification.
//
//   Input → tasks with no prerequisites → … (depends_on) … → tasks nothing depends on → Output
//   Agent → task it performs (task.agent_id)
//   Agent → tool it may use (agent.tools)
//   Model: the project model (spec.llm), used by every agent
//
// A reference to something the spec does not define (an unknown agent, task or tool) still
// gets a node, marked `missing`, so the dangling reference is visible on the canvas. The
// validation panel explains it; saving is blocked until it is fixed.

import type { Spec } from '@/api/types';
import { nodeKey, type EdgeKind, type Graph, type GraphEdge, type GraphNode, type NodeKind } from './types';

const unique = (items: readonly string[] | undefined | null): string[] => [...new Set(items ?? [])];

export function edgeKey(kind: EdgeKind, from: string, to: string): string {
  return `${kind}:${from}->${to}`;
}

export function deriveGraph(spec: Spec): Graph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const nodeSeen = new Set<string>();
  const edgeSeen = new Set<string>();

  const addNode = (kind: NodeKind, key: string, ref: string, missing = false) => {
    if (nodeSeen.has(key)) return key;
    nodeSeen.add(key);
    nodes.push({ key, kind, ref, missing });
    return key;
  };
  const addEdge = (kind: EdgeKind, from: string, to: string) => {
    const key = edgeKey(kind, from, to);
    if (edgeSeen.has(key)) return;
    edgeSeen.add(key);
    edges.push({ key, kind, from, to });
  };

  const tasks = spec.tasks ?? [];
  const agents = spec.agents ?? [];
  const tools = spec.tools ?? [];
  const taskIds = new Set(tasks.map((t) => t.id));
  const agentIds = new Set(agents.map((a) => a.id));
  const toolIds = new Set(tools.map((t) => t.id));

  addNode('input', nodeKey.input, '');
  for (const task of tasks) addNode('task', nodeKey.task(task.id), task.id);
  addNode('output', nodeKey.output, '');
  for (const agent of agents) addNode('agent', nodeKey.agent(agent.id), agent.id);
  for (const tool of tools) addNode('tool', nodeKey.tool(tool.id), tool.id);
  addNode('model', nodeKey.model, '');

  const depended = new Set(tasks.flatMap((t) => t.depends_on ?? []));
  for (const task of tasks) {
    const key = nodeKey.task(task.id);
    const deps = unique(task.depends_on);
    if (deps.length === 0) addEdge('start', nodeKey.input, key);
    for (const dep of deps) {
      const from = addNode('task', nodeKey.task(dep), dep, !taskIds.has(dep));
      addEdge('depends', from, key);
    }
    if (!depended.has(task.id)) addEdge('finish', key, nodeKey.output);
    const agent = addNode('agent', nodeKey.agent(task.agent_id), task.agent_id, !agentIds.has(task.agent_id));
    addEdge('performs', agent, key);
  }
  for (const agent of agents) {
    for (const toolId of unique(agent.tools)) {
      const tool = addNode('tool', nodeKey.tool(toolId), toolId, !toolIds.has(toolId));
      addEdge('uses', nodeKey.agent(agent.id), tool);
    }
  }
  return { nodes, edges };
}

/** 1-based position of each task in the spec ("Step 2"). */
export function stepNumbers(spec: Spec): Map<string, number> {
  const numbers = new Map<string, number>();
  (spec.tasks ?? []).forEach((task, index) => {
    if (!numbers.has(task.id)) numbers.set(task.id, index + 1);
  });
  return numbers;
}

/** Edges touching a node, split by direction. */
export function incidentEdges(graph: Graph, key: string): { incoming: GraphEdge[]; outgoing: GraphEdge[] } {
  return {
    incoming: graph.edges.filter((e) => e.to === key),
    outgoing: graph.edges.filter((e) => e.from === key),
  };
}
