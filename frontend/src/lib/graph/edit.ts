// Graph edits as pure functions on the specification. Each returns a new spec (or a reason
// the edit is not possible); nothing is mutated. Tools come only from the server's catalogue
// and permissions are re-derived from it after every tool change (lib/spec-edit), so an edit
// can never grant more than the catalogue implies.

import type { CatalogTool, Spec, SpecAgent, SpecTask } from '@/api/types';
import { limitsOf, llmOf, recompute, setApproval, setKnowledge } from '@/lib/spec-edit';
import { idProblem, snakeId, uniqueId } from './ids';
import { nodeKey, parseNodeKey, type GraphEdge, type NodeKind } from './types';

export type EditResult = { ok: true; spec: Spec } | { ok: false; reason: string };

const ok = (spec: Spec): EditResult => ({ ok: true, spec });
const no = (reason: string): EditResult => ({ ok: false, reason });
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const tasksOf = (spec: Spec): SpecTask[] => spec.tasks ?? [];
const agentsOf = (spec: Spec): SpecAgent[] => spec.agents ?? [];
const toolsOf = (spec: Spec) => spec.tools ?? [];

// ── dependencies ───────────────────────────────────────────────────────

/** Tasks that `taskId` waits for, directly or indirectly. */
export function prerequisites(spec: Spec, taskId: string): Set<string> {
  const deps = new Map(tasksOf(spec).map((t) => [t.id, t.depends_on ?? []]));
  const out = new Set<string>();
  const walk = (id: string) => {
    for (const dep of deps.get(id) ?? []) {
      if (out.has(dep)) continue;
      out.add(dep);
      walk(dep);
    }
  };
  walk(taskId);
  return out;
}

/** True if making `taskId` wait for `depId` would create a loop. */
export function wouldCycle(spec: Spec, taskId: string, depId: string): boolean {
  return taskId === depId || prerequisites(spec, depId).has(taskId);
}

/** Replace a task's prerequisites (refuses a loop or an unknown step). */
export function setDependencies(spec: Spec, taskId: string, deps: string[]): EditResult {
  const ids = new Set(tasksOf(spec).map((t) => t.id));
  if (!ids.has(taskId)) return no(`There is no step '${taskId}'.`);
  const next = [...new Set(deps)];
  for (const dep of next) {
    if (!ids.has(dep)) return no(`There is no step '${dep}'.`);
  }
  const trial: Spec = { ...spec, tasks: tasksOf(spec).map((t) => (t.id === taskId ? { ...t, depends_on: [] } : t)) };
  for (const dep of next) {
    if (wouldCycle(trial, taskId, dep)) return no(`'${dep}' already waits for '${taskId}', so this would create a loop.`);
  }
  return ok({ ...spec, tasks: tasksOf(spec).map((t) => (t.id === taskId ? { ...t, depends_on: next } : t)) });
}

// ── adding ─────────────────────────────────────────────────────────────

export interface Added {
  spec: Spec;
  id: string;
}

/** Add a step. It runs after `after` when given (else it starts from the input). */
export function addTask(spec: Spec, opts: { agentId?: string; after?: string; description?: string } = {}): Added {
  const agentId = opts.agentId ?? agentsOf(spec)[0]?.id ?? '';
  const description = opts.description ?? 'New step';
  const id = uniqueId(snakeId(description, 'step'), tasksOf(spec).map((t) => t.id));
  const after = opts.after && tasksOf(spec).some((t) => t.id === opts.after) ? [opts.after] : [];
  const task: SpecTask = { id, description, agent_id: agentId, expected_output: '', depends_on: after };
  return { spec: { ...spec, tasks: [...tasksOf(spec), task] }, id };
}

/** Add an agent with no tools and no steps yet. */
export function addAgent(spec: Spec, role = 'New agent'): Added {
  const id = uniqueId(snakeId(role, 'agent'), agentsOf(spec).map((a) => a.id));
  const agent: SpecAgent = { id, role, goal: '', backstory: '', tools: [], llm_override: null };
  return { spec: { ...spec, agents: [...agentsOf(spec), agent] }, id };
}

/** Declare a catalogue tool and give it to `agentIds`; permissions follow the catalogue. */
export function addCatalogTool(spec: Spec, tool: CatalogTool, catalog: CatalogTool[], agentIds: string[] = []): Added {
  if (!catalog.some((c) => c.name === tool.name)) throw new Error(`'${tool.name}' is not in the tool catalogue`);
  const next = clone(spec);
  const id = uniqueId(snakeId(tool.name, 'tool'), toolsOf(next).map((t) => t.id));
  next.tools = [...toolsOf(next), { id, template: tool.name, inputs: {} }];
  const give = new Set(agentIds);
  next.agents = agentsOf(next).map((a) => (give.has(a.id) ? { ...a, tools: [...(a.tools ?? []), id] } : a));
  return { spec: recompute(next, catalog), id };
}

// ── removing ───────────────────────────────────────────────────────────

/** Remove a step. Steps that waited for it wait for its prerequisites instead. */
export function removeTask(spec: Spec, id: string): EditResult {
  const tasks = tasksOf(spec);
  const removed = tasks.find((t) => t.id === id);
  if (!removed) return no(`There is no step '${id}'.`);
  if (tasks.length === 1) return no('An agent needs at least one step.');
  const inherited = removed.depends_on ?? [];
  return ok({
    ...spec,
    tasks: tasks
      .filter((t) => t.id !== id)
      .map((t) =>
        (t.depends_on ?? []).includes(id)
          ? { ...t, depends_on: [...new Set((t.depends_on ?? []).flatMap((d) => (d === id ? inherited : [d])))] }
          : t,
      ),
  });
}

export function removeAgentProblem(spec: Spec, id: string): string | null {
  if (agentsOf(spec).length <= 1) return 'An agent needs at least one agent to perform its steps.';
  const steps = tasksOf(spec).filter((t) => t.agent_id === id).length;
  if (steps > 0) return `It performs ${steps === 1 ? 'a step' : `${steps} steps`}. Assign ${steps === 1 ? 'it' : 'them'} to another agent first.`;
  return null;
}

export function removeAgent(spec: Spec, id: string): EditResult {
  if (!agentsOf(spec).some((a) => a.id === id)) return no(`There is no agent '${id}'.`);
  const problem = removeAgentProblem(spec, id);
  if (problem) return no(problem);
  return ok({ ...spec, agents: agentsOf(spec).filter((a) => a.id !== id) });
}

/** Remove a declared tool, every agent's use of it and its approval rule. */
export function removeToolEntry(spec: Spec, id: string, catalog: CatalogTool[]): EditResult {
  if (!toolsOf(spec).some((t) => t.id === id)) return no(`There is no tool '${id}'.`);
  const next = clone(spec);
  next.tools = toolsOf(next).filter((t) => t.id !== id);
  next.agents = agentsOf(next).map((a) => ({ ...a, tools: (a.tools ?? []).filter((t) => t !== id) }));
  return ok(recompute(next, catalog));
}

/** Why a node cannot be removed, or null. */
export function removeNodeProblem(spec: Spec, key: string): string | null {
  const { kind, ref } = parseNodeKey(key);
  if (kind === 'input' || kind === 'output') return 'Input and output are part of every workflow.';
  if (kind === 'model') return 'Every agent needs a model. Change it in the inspector instead.';
  if (kind === 'task') {
    if (!tasksOf(spec).some((t) => t.id === ref)) return 'This step is not defined; remove the references to it instead.';
    return tasksOf(spec).length <= 1 ? 'An agent needs at least one step.' : null;
  }
  if (kind === 'agent') {
    if (!agentsOf(spec).some((a) => a.id === ref)) return 'This agent is not defined; assign its steps to another agent instead.';
    return removeAgentProblem(spec, ref);
  }
  if (!toolsOf(spec).some((t) => t.id === ref)) return 'This tool is not defined; remove it from the agents that list it instead.';
  return null;
}

export function removeNode(spec: Spec, key: string, catalog: CatalogTool[]): EditResult {
  const problem = removeNodeProblem(spec, key);
  if (problem) return no(problem);
  const { kind, ref } = parseNodeKey(key);
  if (kind === 'task') return removeTask(spec, ref);
  if (kind === 'agent') return removeAgent(spec, ref);
  return removeToolEntry(spec, ref, catalog);
}

// ── connecting ─────────────────────────────────────────────────────────

interface Endpoint {
  kind: NodeKind;
  ref: string;
  defined: boolean;
}

function endpoint(spec: Spec, key: string): Endpoint {
  const { kind, ref } = parseNodeKey(key);
  const defined =
    kind === 'task'
      ? tasksOf(spec).some((t) => t.id === ref)
      : kind === 'agent'
        ? agentsOf(spec).some((a) => a.id === ref)
        : kind === 'tool'
          ? toolsOf(spec).some((t) => t.id === ref)
          : true;
  return { kind, ref, defined };
}

/**
 * Connect two nodes. What a connection means follows from the kinds:
 * step → step: the second waits for the first; agent ↔ step: the agent performs the step;
 * agent ↔ tool: the agent may use the tool.
 */
export function connect(spec: Spec, fromKey: string, toKey: string): EditResult {
  if (fromKey === toKey) return no('Choose a different node to connect to.');
  const a = endpoint(spec, fromKey);
  const b = endpoint(spec, toKey);
  if (!a.defined || !b.defined) return no('That node is a missing reference. Fix the reference first.');
  const kinds = `${a.kind}>${b.kind}`;
  if (kinds === 'task>task') {
    const task = tasksOf(spec).find((t) => t.id === b.ref)!;
    if ((task.depends_on ?? []).includes(a.ref)) return no(`'${b.ref}' already waits for '${a.ref}'.`);
    if (wouldCycle(spec, b.ref, a.ref)) return no(`'${a.ref}' already waits for '${b.ref}', so this would create a loop.`);
    return setDependencies(spec, b.ref, [...(task.depends_on ?? []), a.ref]);
  }
  if (kinds === 'agent>task' || kinds === 'task>agent') {
    const [agentId, taskId] = a.kind === 'agent' ? [a.ref, b.ref] : [b.ref, a.ref];
    const task = tasksOf(spec).find((t) => t.id === taskId)!;
    if (task.agent_id === agentId) return no(`'${agentId}' already performs '${taskId}'.`);
    return ok(updateTask(spec, taskId, { agent_id: agentId }));
  }
  if (kinds === 'agent>tool' || kinds === 'tool>agent') {
    const [agentId, toolId] = a.kind === 'agent' ? [a.ref, b.ref] : [b.ref, a.ref];
    const agent = agentsOf(spec).find((x) => x.id === agentId)!;
    if ((agent.tools ?? []).includes(toolId)) return no(`'${agentId}' can already use '${toolId}'.`);
    return ok(setAgentTool(spec, agentId, toolId, true));
  }
  if (a.kind === 'input' || b.kind === 'input') return no('Steps that wait for nothing start from the input automatically.');
  if (a.kind === 'output' || b.kind === 'output') return no('Steps nothing waits for deliver the output automatically.');
  if (a.kind === 'model' || b.kind === 'model') return no('Every agent uses the project model.');
  if (a.kind === 'agent' && b.kind === 'agent') return no('Agents work through steps. Connect an agent to a step or a tool.');
  return no('Tools are used by agents. Connect the tool to the agent that performs the step.');
}

/** Why `fromKey` cannot connect to `toKey`, or null when it can. */
export function connectProblem(spec: Spec, fromKey: string, toKey: string): string | null {
  const result = connect(spec, fromKey, toKey);
  return result.ok ? null : result.reason;
}

/** Why an edge cannot be removed on its own, or null. */
export function edgeRemovalProblem(edge: GraphEdge): string | null {
  if (edge.kind === 'start') return 'This connection is automatic: the step waits for nothing, so it starts from the input.';
  if (edge.kind === 'finish') return 'This connection is automatic: nothing waits for this step, so its result is the output.';
  if (edge.kind === 'performs') return 'Every step needs an agent. Assign the step to another agent instead.';
  return null;
}

export function disconnect(spec: Spec, edge: GraphEdge): EditResult {
  const problem = edgeRemovalProblem(edge);
  if (problem) return no(problem);
  const from = parseNodeKey(edge.from);
  const to = parseNodeKey(edge.to);
  if (edge.kind === 'depends') {
    const task = tasksOf(spec).find((t) => t.id === to.ref);
    if (!task) return no(`There is no step '${to.ref}'.`);
    return ok({
      ...spec,
      tasks: tasksOf(spec).map((t) => (t.id === to.ref ? { ...t, depends_on: (t.depends_on ?? []).filter((d) => d !== from.ref) } : t)),
    });
  }
  return ok(setAgentTool(spec, from.ref, to.ref, false));
}

// ── field updates ──────────────────────────────────────────────────────

export function updateTask(spec: Spec, id: string, patch: Partial<Pick<SpecTask, 'description' | 'expected_output' | 'agent_id'>>): Spec {
  return { ...spec, tasks: tasksOf(spec).map((t) => (t.id === id ? { ...t, ...patch } : t)) };
}

export function updateAgent(spec: Spec, id: string, patch: Partial<Pick<SpecAgent, 'role' | 'goal' | 'backstory'>>): Spec {
  return { ...spec, agents: agentsOf(spec).map((a) => (a.id === id ? { ...a, ...patch } : a)) };
}

export function setAgentTool(spec: Spec, agentId: string, toolId: string, on: boolean): Spec {
  return {
    ...spec,
    agents: agentsOf(spec).map((a) => {
      if (a.id !== agentId) return a;
      const tools = (a.tools ?? []).filter((t) => t !== toolId);
      return { ...a, tools: on ? [...tools, toolId] : tools };
    }),
  };
}

export function setToolInputs(spec: Spec, toolId: string, inputs: Record<string, string>): Spec {
  return { ...spec, tools: toolsOf(spec).map((t) => (t.id === toolId ? { ...t, inputs: { ...inputs } } : t)) };
}

/** Ask before a tool runs. Tools the catalogue marks as sensitive always ask. */
export function setToolApproval(spec: Spec, toolId: string, on: boolean): Spec {
  return setApproval(spec, toolId, on);
}

export function updateLlm(spec: Spec, patch: Partial<NonNullable<Spec['llm']>>): Spec {
  return { ...spec, llm: { ...llmOf(spec), ...patch } };
}

export function updateLimits(spec: Spec, patch: Partial<NonNullable<Spec['limits']>>): Spec {
  return { ...spec, limits: { ...limitsOf(spec), ...patch } };
}

export function updateMemory(spec: Spec, patch: Partial<NonNullable<Spec['memory']>>): Spec {
  return { ...spec, memory: { conversation: true, max_turns: 20, ...spec.memory, ...patch } };
}

export function setKnowledgeTopK(spec: Spec, topK: number): Spec {
  return { ...spec, knowledge: { enabled: Boolean(spec.knowledge?.enabled), top_k: topK } };
}

/** Answer from documents on/off (adds or removes the document tools, as Create does). */
export function setKnowledgeEnabled(spec: Spec, on: boolean, catalog: CatalogTool[]): Spec {
  return setKnowledge(spec, on, catalog);
}

export function setInstructions(spec: Spec, instructions: string): Spec {
  return { ...spec, instructions };
}

/** Move a step earlier (-1) or later (+1) in the list. Order decides how parallel results are joined. */
export function moveTask(spec: Spec, id: string, delta: -1 | 1): Spec {
  const tasks = [...tasksOf(spec)];
  const i = tasks.findIndex((t) => t.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= tasks.length) return spec;
  [tasks[i], tasks[j]] = [tasks[j], tasks[i]];
  return { ...spec, tasks };
}

/** Rename an id and every reference to it. */
export function renameId(spec: Spec, kind: 'task' | 'agent' | 'tool', from: string, to: string): EditResult {
  const pool = kind === 'task' ? tasksOf(spec) : kind === 'agent' ? agentsOf(spec) : toolsOf(spec);
  if (!pool.some((x) => x.id === from)) return no(`There is no ${kind} '${from}'.`);
  if (from === to) return ok(spec);
  const problem = idProblem(to, pool.map((x) => x.id).filter((id) => id !== from));
  if (problem) return no(problem);
  const swap = (id: string) => (id === from ? to : id);
  if (kind === 'task') {
    return ok({ ...spec, tasks: tasksOf(spec).map((t) => ({ ...t, id: swap(t.id), depends_on: (t.depends_on ?? []).map(swap) })) });
  }
  if (kind === 'agent') {
    return ok({
      ...spec,
      agents: agentsOf(spec).map((a) => ({ ...a, id: swap(a.id) })),
      tasks: tasksOf(spec).map((t) => ({ ...t, agent_id: swap(t.agent_id) })),
    });
  }
  return ok({
    ...spec,
    tools: toolsOf(spec).map((t) => ({ ...t, id: swap(t.id) })),
    agents: agentsOf(spec).map((a) => ({ ...a, tools: (a.tools ?? []).map(swap) })),
    permissions: spec.permissions ? { ...spec.permissions, require_approval: (spec.permissions.require_approval ?? []).map(swap) } : spec.permissions,
  });
}

/** Remove every reference to an undefined step or tool (a missing node). */
export function dropReference(spec: Spec, key: string): EditResult {
  const { kind, ref } = parseNodeKey(key);
  if (kind === 'task') {
    if (tasksOf(spec).some((t) => t.id === ref)) return no(`Step '${ref}' exists; remove the step instead.`);
    return ok({ ...spec, tasks: tasksOf(spec).map((t) => ({ ...t, depends_on: (t.depends_on ?? []).filter((d) => d !== ref) })) });
  }
  if (kind === 'tool') {
    if (toolsOf(spec).some((t) => t.id === ref)) return no(`Tool '${ref}' exists; remove the tool instead.`);
    return ok({
      ...spec,
      agents: agentsOf(spec).map((a) => ({ ...a, tools: (a.tools ?? []).filter((t) => t !== ref) })),
      permissions: spec.permissions ? { ...spec.permissions, require_approval: (spec.permissions.require_approval ?? []).filter((t) => t !== ref) } : spec.permissions,
    });
  }
  return no('Steps need an agent: assign them to an existing agent instead.');
}

/** Give every step of agent `from` (defined or not) to agent `to`. */
export function reassignTasks(spec: Spec, from: string, to: string): EditResult {
  if (!agentsOf(spec).some((a) => a.id === to)) return no(`There is no agent '${to}'.`);
  return ok({ ...spec, tasks: tasksOf(spec).map((t) => (t.agent_id === from ? { ...t, agent_id: to } : t)) });
}

/** The node key after a rename, so the selection and stored position can follow it. */
export function renamedKey(kind: 'task' | 'agent' | 'tool', to: string): string {
  return kind === 'task' ? nodeKey.task(to) : kind === 'agent' ? nodeKey.agent(to) : nodeKey.tool(to);
}
