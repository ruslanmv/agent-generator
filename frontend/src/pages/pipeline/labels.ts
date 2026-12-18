// Plain-language names for graph nodes and connections, shared by the canvas, the list view
// and the inspector.

import type { CatalogTool, Spec } from '@/api/types';
import type { IconName } from '@/components/icons/Icon';
import { llmOf } from '@/lib/spec-edit';
import { parseNodeKey, type EdgeKind, type GraphEdge, type GraphNode, type NodeKind } from '@/lib/graph/types';

export const KIND_LABEL: Record<NodeKind, string> = {
  input: 'Input',
  output: 'Output',
  task: 'Step',
  agent: 'Agent',
  tool: 'Tool',
  model: 'Model',
};

export const KIND_ICON: Record<NodeKind, IconName> = {
  input: 'arrow',
  output: 'check',
  task: 'flow',
  agent: 'agent',
  tool: 'tool',
  model: 'llm',
};

export const EDGE_LABEL: Record<EdgeKind, string> = {
  start: 'starts',
  depends: 'then',
  finish: 'result',
  performs: 'does',
  uses: 'can use',
};

export interface NodeText {
  kind: string;
  title: string;
  detail: string;
}

export function catalogFor(spec: Spec, catalog: CatalogTool[], toolId: string): CatalogTool | undefined {
  const entry = (spec.tools ?? []).find((t) => t.id === toolId);
  return entry ? catalog.find((c) => c.name === entry.template) : undefined;
}

/** What a node shows: its kind ("Step 2"), a title and one line of detail. */
export function nodeText(spec: Spec, catalog: CatalogTool[], node: GraphNode, steps: Map<string, number>): NodeText {
  if (node.missing) return { kind: `Missing ${KIND_LABEL[node.kind].toLowerCase()}`, title: node.ref || '(empty id)', detail: 'Referenced but not defined' };
  switch (node.kind) {
    case 'input':
      return { kind: 'Input', title: 'Your message', detail: 'What you ask the agent' };
    case 'output':
      return { kind: 'Output', title: 'Result', detail: 'From the final steps' };
    case 'model': {
      const llm = llmOf(spec);
      return { kind: 'Model', title: llm.model || 'No model named', detail: `${llm.provider} · temperature ${llm.temperature}` };
    }
    case 'task': {
      const task = spec.tasks.find((t) => t.id === node.ref);
      const agent = spec.agents.find((a) => a.id === task?.agent_id);
      return {
        kind: `Step ${steps.get(node.ref) ?? ''}`.trim(),
        title: task?.description?.trim() || 'No description',
        detail: agent ? `by ${agent.role || agent.id}` : `by ${task?.agent_id ?? '?'}`,
      };
    }
    case 'agent': {
      const agent = spec.agents.find((a) => a.id === node.ref);
      const steps = spec.tasks.filter((t) => t.agent_id === node.ref).length;
      const tools = new Set(agent?.tools ?? []).size;
      return {
        kind: 'Agent',
        title: agent?.role?.trim() || node.ref,
        detail: `${steps} ${steps === 1 ? 'step' : 'steps'} · ${tools} ${tools === 1 ? 'tool' : 'tools'}`,
      };
    }
    case 'tool': {
      const entry = catalogFor(spec, catalog, node.ref);
      const tool = (spec.tools ?? []).find((t) => t.id === node.ref);
      return { kind: 'Tool', title: entry?.title ?? tool?.template ?? node.ref, detail: entry ? entry.name : 'Not in the catalogue' };
    }
  }
}

/** A short title for any node key (used in edge descriptions and messages). */
export function nodeName(spec: Spec, catalog: CatalogTool[], key: string): string {
  const { kind, ref } = parseNodeKey(key);
  if (kind === 'input') return 'Input';
  if (kind === 'output') return 'Output';
  if (kind === 'model') return 'the model';
  if (kind === 'task') {
    const index = spec.tasks.findIndex((t) => t.id === ref);
    return index >= 0 ? `step ${index + 1} (${ref})` : `step '${ref}'`;
  }
  if (kind === 'agent') {
    const agent = spec.agents.find((a) => a.id === ref);
    return agent?.role ? `${agent.role}` : `agent '${ref}'`;
  }
  return catalogFor(spec, catalog, ref)?.title ?? `tool '${ref}'`;
}

/** One sentence describing a connection. */
export function edgeSentence(spec: Spec, catalog: CatalogTool[], edge: GraphEdge): string {
  const from = nodeName(spec, catalog, edge.from);
  const to = nodeName(spec, catalog, edge.to);
  switch (edge.kind) {
    case 'start':
      return `${capital(to)} starts from the input: it waits for no other step.`;
    case 'depends':
      return `${capital(to)} waits for ${from} and receives its result.`;
    case 'finish':
      return `${capital(from)} is a final step: its result becomes the output.`;
    case 'performs':
      return `${capital(from)} performs ${to}.`;
    case 'uses':
      return `${capital(from)} may use ${to}.`;
  }
}

/** What connecting `from` to `to` would do, assuming it is allowed. */
export function connectionSentence(spec: Spec, catalog: CatalogTool[], from: string, to: string): string {
  const a = parseNodeKey(from);
  const b = parseNodeKey(to);
  const name = (key: string) => nodeName(spec, catalog, key);
  if (a.kind === 'task' && b.kind === 'task') return `${capital(name(to))} will wait for ${name(from)}`;
  if (a.kind === 'agent' && b.kind === 'task') return `${capital(name(from))} will perform ${name(to)}`;
  if (a.kind === 'task' && b.kind === 'agent') return `${capital(name(to))} will perform ${name(from)}`;
  if (a.kind === 'agent' && b.kind === 'tool') return `${capital(name(from))} may use ${name(to)}`;
  if (a.kind === 'tool' && b.kind === 'agent') return `${capital(name(to))} may use ${name(from)}`;
  return `Connect ${name(from)} to ${name(to)}`;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function shortHash(hash: string | null | undefined): string {
  if (!hash) return '–';
  const hex = hash.replace(/^sha256:/, '');
  return `sha256:${hex.slice(0, 12)}…`;
}
