// Structural edits to a draft specification: framework, orchestration pattern, agents and
// tasks. Every function returns a new specification; the backend validates the result
// again before anything is stored.
//
// Task dependencies may only point at earlier tasks, so the editor can never produce a
// cycle. The runtime executes the graph `depends_on` defines (independent tasks in
// parallel), which is what the patterns below describe.

import type { Spec, SpecAgent, SpecTask } from '@/api/types';
import type { FrameworkEntry } from '@/api/studio';

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export type PatternId = 'single' | 'sequential' | 'parallel';

/** The pattern the task graph currently has, or `custom` when it matches none. */
export function detectPattern(spec: Spec): PatternId | 'custom' {
  const tasks = spec.tasks;
  const deps = (t: SpecTask) => t.depends_on ?? [];
  if (tasks.length === 1) return deps(tasks[0]).length === 0 ? 'single' : 'custom';
  const chain = tasks.every((t, i) => (i === 0 ? deps(t).length === 0 : deps(t).length === 1 && deps(t)[0] === tasks[i - 1].id));
  if (chain) return 'sequential';
  const last = tasks[tasks.length - 1];
  const earlier = tasks.slice(0, -1);
  const merge =
    tasks.length >= 3 &&
    earlier.every((t) => deps(t).length === 0) &&
    deps(last).length === earlier.length &&
    earlier.every((t) => deps(last).includes(t.id));
  return merge ? 'parallel' : 'custom';
}

/** Why a pattern cannot be applied to this specification, or `null` if it can. */
export function patternBlocker(spec: Spec, pattern: PatternId): string | null {
  const n = spec.tasks.length;
  if (pattern === 'single' && n !== 1) return `This draft has ${n} steps. A single agent has exactly one.`;
  if (pattern === 'sequential' && n < 2) return 'Add a second step first.';
  if (pattern === 'parallel' && n < 3) return 'Needs at least three steps: two or more in parallel and one that merges them.';
  return null;
}

/** Rewrite the task dependencies to follow a pattern. */
export function applyPattern(spec: Spec, pattern: PatternId): Spec {
  if (patternBlocker(spec, pattern)) return spec;
  const next = clone(spec);
  const ids = next.tasks.map((t) => t.id);
  next.tasks = next.tasks.map((task, i) => {
    if (pattern === 'single') return { ...task, depends_on: [] };
    if (pattern === 'sequential') return { ...task, depends_on: i === 0 ? [] : [ids[i - 1]] };
    const last = i === ids.length - 1;
    return { ...task, depends_on: last ? ids.slice(0, -1) : [] };
  });
  return next;
}

/** Switch framework, keeping only options the new framework supports. */
export function setFramework(spec: Spec, entry: FrameworkEntry): Spec {
  if (!entry.spec_id) return spec;
  const next = clone(spec);
  next.framework = entry.spec_id as Spec['framework'];
  const modes = entry.artifact_modes ?? [];
  if (modes.length && !modes.includes(next.artifact_mode ?? 'code_only')) {
    next.artifact_mode = modes[0] as Spec['artifact_mode'];
  }
  if (!entry.mcp_wrapper && next.runtime?.mcp_wrapper) {
    next.runtime = { ...next.runtime, mcp_wrapper: false };
  }
  return next;
}

const RUNTIME_DEFAULTS = { serve_api: false, mcp_wrapper: false, mcp_port: 8080, healthcheck_path: '/health' };

export function setMcpWrapper(spec: Spec, on: boolean): Spec {
  const next = clone(spec);
  next.runtime = { ...RUNTIME_DEFAULTS, ...next.runtime, mcp_wrapper: on };
  return next;
}

/** Record (or clear) where the generated project is meant to be deployed. Metadata only. */
export function setDeploymentTarget(spec: Spec, cloud: string): Spec {
  const next = clone(spec);
  const metadata = { ...(next.metadata ?? {}) };
  if (cloud) metadata.deployment_target = cloud;
  else delete metadata.deployment_target;
  next.metadata = metadata;
  return next;
}

function uniqueId(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const root = base.replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'item';
  if (!used.has(root)) return root;
  for (let n = 2; ; n += 1) if (!used.has(`${root}_${n}`)) return `${root}_${n}`;
}

export function snakeId(text: string): string {
  return (
    text
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'item'
  );
}

export function addAgent(spec: Spec, role = 'New agent'): Spec {
  const next = clone(spec);
  const id = uniqueId(snakeId(role), next.agents.map((a) => a.id));
  next.agents = [...next.agents, { id, role, goal: '', backstory: '', tools: [] }];
  return next;
}

/** Tasks that would lose their agent if it were removed. */
export function tasksOfAgent(spec: Spec, agentId: string): SpecTask[] {
  return spec.tasks.filter((t) => t.agent_id === agentId);
}

export function removeAgent(spec: Spec, agentId: string): Spec {
  if (spec.agents.length <= 1 || tasksOfAgent(spec, agentId).length) return spec;
  const next = clone(spec);
  next.agents = next.agents.filter((a) => a.id !== agentId);
  return next;
}

export function updateAgent(spec: Spec, agentId: string, change: Partial<Omit<SpecAgent, 'id'>>): Spec {
  const next = clone(spec);
  next.agents = next.agents.map((a) => (a.id === agentId ? { ...a, ...change } : a));
  return next;
}

/** Give or take one of the specification's tools from an agent. */
export function setAgentTool(spec: Spec, agentId: string, toolId: string, on: boolean): Spec {
  const next = clone(spec);
  next.agents = next.agents.map((a) => {
    if (a.id !== agentId) return a;
    const tools = new Set(a.tools ?? []);
    if (on) tools.add(toolId);
    else tools.delete(toolId);
    return { ...a, tools: (next.tools ?? []).map((t) => t.id).filter((id) => tools.has(id)) };
  });
  return next;
}

/** Append a task, run after the current last task, handled by `agentId`. */
export function addTask(spec: Spec, agentId: string): Spec {
  const next = clone(spec);
  const id = uniqueId('step', next.tasks.map((t) => t.id));
  const previous = next.tasks[next.tasks.length - 1];
  next.tasks = [
    ...next.tasks,
    { id, description: '', agent_id: agentId, expected_output: '', depends_on: previous ? [previous.id] : [] },
  ];
  return next;
}

export function removeTask(spec: Spec, taskId: string): Spec {
  if (spec.tasks.length <= 1) return spec;
  const next = clone(spec);
  next.tasks = next.tasks
    .filter((t) => t.id !== taskId)
    .map((t) => ({ ...t, depends_on: (t.depends_on ?? []).filter((d) => d !== taskId) }));
  return next;
}

export function updateTask(spec: Spec, taskId: string, change: Partial<Omit<SpecTask, 'id' | 'depends_on'>>): Spec {
  const next = clone(spec);
  next.tasks = next.tasks.map((t) => (t.id === taskId ? { ...t, ...change } : t));
  return next;
}

/** Set one dependency. Only earlier tasks are accepted, which rules out cycles. */
export function setDependency(spec: Spec, taskId: string, dependsOn: string, on: boolean): Spec {
  const index = spec.tasks.findIndex((t) => t.id === taskId);
  const depIndex = spec.tasks.findIndex((t) => t.id === dependsOn);
  if (index < 0 || depIndex < 0 || depIndex >= index) return spec;
  const next = clone(spec);
  const order = next.tasks.map((t) => t.id);
  next.tasks = next.tasks.map((t) => {
    if (t.id !== taskId) return t;
    const deps = new Set(t.depends_on ?? []);
    if (on) deps.add(dependsOn);
    else deps.delete(dependsOn);
    return { ...t, depends_on: order.filter((id) => deps.has(id)) };
  });
  return next;
}

/**
 * Move a task up or down. A move that would put a task before one of its prerequisites
 * (or after a task that depends on it) is refused, so dependencies stay "earlier only".
 */
export function moveTask(spec: Spec, taskId: string, direction: -1 | 1): Spec {
  const index = spec.tasks.findIndex((t) => t.id === taskId);
  const other = index + direction;
  if (index < 0 || other < 0 || other >= spec.tasks.length) return spec;
  const [first, second] = direction === -1 ? [spec.tasks[other], spec.tasks[index]] : [spec.tasks[index], spec.tasks[other]];
  if ((second.depends_on ?? []).includes(first.id)) return spec;
  const next = clone(spec);
  const tasks = [...next.tasks];
  [tasks[index], tasks[other]] = [tasks[other], tasks[index]];
  next.tasks = tasks;
  return next;
}

export function canMoveTask(spec: Spec, taskId: string, direction: -1 | 1): boolean {
  return moveTask(spec, taskId, direction) !== spec;
}

/** Problems the wizard can point at before asking the server. */
export function structureProblems(spec: Spec): string[] {
  const problems: string[] = [];
  spec.agents.forEach((a) => {
    if (!a.role.trim()) problems.push(`Agent "${a.id}" needs a role.`);
    if (!a.goal.trim()) problems.push(`Agent "${a.role || a.id}" needs a goal.`);
  });
  spec.tasks.forEach((t, i) => {
    if (!t.description.trim()) problems.push(`Step ${i + 1} needs a description.`);
    if (!t.expected_output.trim()) problems.push(`Step ${i + 1} needs an expected result.`);
  });
  return problems;
}
