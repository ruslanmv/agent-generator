// Client-side checks of a draft specification, mirroring the server's rules so problems show
// while editing. The server validates again on save and stays authoritative.
//
// Mirrors: ProjectSpec field constraints and validate_references
// (agent_generator/domain/project_spec.py), SpecValidator (validators/spec_validator.py) and,
// for agents that run here (LangGraph), check_spec_tools (agent_runtime/tools/__init__.py).

import type { CatalogTool, Spec } from '@/api/types';
import { permissionsOf } from '@/lib/spec-edit';
import { SAFE_ID, SNAKE_ID } from './ids';
import { nodeKey } from './types';

export type IssueLevel = 'error' | 'warning';

export interface Issue {
  level: IssueLevel;
  code: string;
  message: string;
  /** Node key the issue is about, when there is one. */
  target?: string;
}

export const RUNNABLE_FRAMEWORK = 'langgraph';
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

const RANGES: { path: [string, string]; label: string; min: number; max: number; integer: boolean }[] = [
  { path: ['limits', 'max_steps'], label: 'Model turns per step', min: 1, max: 50, integer: true },
  { path: ['limits', 'max_tool_calls'], label: 'Tool calls per run', min: 0, max: 200, integer: true },
  { path: ['limits', 'timeout_seconds'], label: 'Time limit', min: 5, max: 3600, integer: true },
  { path: ['llm', 'temperature'], label: 'Temperature', min: 0, max: 2, integer: false },
  { path: ['llm', 'max_tokens'], label: 'Max tokens per reply', min: 16, max: 32768, integer: true },
  { path: ['knowledge', 'top_k'], label: 'Passages per search', min: 1, max: 20, integer: true },
  { path: ['memory', 'max_turns'], label: 'Conversation turns kept', min: 0, max: 200, integer: true },
  { path: ['runtime', 'mcp_port'], label: 'MCP port', min: 1, max: 65535, integer: true },
];

function duplicates(ids: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const id of ids) (seen.has(id) ? dup : seen).add(id);
  return [...dup];
}

/** Every dependency cycle, each as a path that starts and ends on the same task. */
export function findCycles(spec: Spec): string[][] {
  const deps = new Map<string, string[]>();
  for (const task of spec.tasks ?? []) if (!deps.has(task.id)) deps.set(task.id, task.depends_on ?? []);
  const state = new Map<string, 'active' | 'done'>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenCycles = new Set<string>();
  const visit = (id: string) => {
    state.set(id, 'active');
    stack.push(id);
    for (const dep of deps.get(id) ?? []) {
      if (!deps.has(dep)) continue;
      if (state.get(dep) === 'active') {
        const cycle = [...stack.slice(stack.indexOf(dep)), dep].reverse();
        const sig = [...new Set(cycle)].sort().join('|');
        if (!seenCycles.has(sig)) {
          seenCycles.add(sig);
          cycles.push(cycle);
        }
      } else if (!state.has(dep)) visit(dep);
    }
    stack.pop();
    state.set(id, 'done');
  };
  for (const id of deps.keys()) if (!state.has(id)) visit(id);
  return cycles;
}

export function validateSpec(spec: Spec, catalog: CatalogTool[]): Issue[] {
  const issues: Issue[] = [];
  const error = (code: string, message: string, target?: string) => issues.push({ level: 'error', code, message, target });
  const warn = (code: string, message: string, target?: string) => issues.push({ level: 'warning', code, message, target });

  const agents = spec.agents ?? [];
  const tasks = spec.tasks ?? [];
  const tools = spec.tools ?? [];
  const agentIds = new Set(agents.map((a) => a.id));
  const taskIds = new Set(tasks.map((t) => t.id));
  const toolIds = new Set(tools.map((t) => t.id));

  // ── project ──
  if (!NAME_PATTERN.test(spec.name ?? '')) error('name', 'The project name must be lowercase letters, digits and hyphens.');
  if ((spec.description ?? '').length > 500) error('description', 'The description is longer than 500 characters.');
  if ((spec.instructions ?? '').length > 8000) error('instructions', 'The instructions are longer than 8000 characters.');
  if (agents.length === 0) error('no_agents', 'Add at least one agent.');
  if (tasks.length === 0) error('no_tasks', 'Add at least one step.');
  for (const range of RANGES) {
    const section = (spec as unknown as Record<string, Record<string, unknown> | undefined>)[range.path[0]];
    const value = section?.[range.path[1]];
    if (value === undefined) continue;
    const target = range.path[0] === 'llm' ? nodeKey.model : undefined;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < range.min || value > range.max) {
      error('range', `${range.label} must be between ${range.min} and ${range.max}.`, target);
    } else if (range.integer && !Number.isInteger(value)) {
      error('range', `${range.label} must be a whole number.`, target);
    }
  }
  if (!(spec.llm?.model ?? 'x').trim()) warn('no_model', 'No model is named. Runs fail until a model is chosen.', nodeKey.model);

  // ── ids ──
  for (const id of duplicates(agents.map((a) => a.id))) error('duplicate_agent', `Two agents use the id '${id}'.`, nodeKey.agent(id));
  for (const id of duplicates(tasks.map((t) => t.id))) error('duplicate_task', `Two steps use the id '${id}'.`, nodeKey.task(id));
  for (const id of duplicates(tools.map((t) => t.id))) error('duplicate_tool', `Two tools use the id '${id}'.`, nodeKey.tool(id));
  const checkId = (id: string, what: string, target: string, strict: boolean) => {
    if (!id) error('empty_id', `A ${what} has an empty id.`, target);
    else if (strict && !SAFE_ID.test(id)) {
      error('tool_id', `Tool id '${id}' is given to the model as a function name: use letters, digits, '_' or '-' (at most 64).`, target);
    } else if (!SNAKE_ID.test(id)) warn('id_style', `The ${what} id '${id}' is not snake_case.`, target);
  };
  agents.forEach((a) => checkId(a.id, 'agent', nodeKey.agent(a.id), false));
  tasks.forEach((t) => checkId(t.id, 'step', nodeKey.task(t.id), false));
  tools.forEach((t) => checkId(t.id, 'tool', nodeKey.tool(t.id), true));

  // ── references ──
  for (const task of tasks) {
    const target = nodeKey.task(task.id);
    if (!agentIds.has(task.agent_id)) error('unknown_agent', `Step '${task.id}' is assigned to unknown agent '${task.agent_id}'.`, target);
    const deps = task.depends_on ?? [];
    for (const dep of new Set(deps)) {
      if (dep === task.id) error('self_dependency', `Step '${task.id}' waits for itself.`, target);
      else if (!taskIds.has(dep)) error('unknown_task', `Step '${task.id}' waits for unknown step '${dep}'.`, target);
    }
    if (new Set(deps).size !== deps.length) warn('duplicate_dependency', `Step '${task.id}' lists the same prerequisite twice.`, target);
    if (!task.description?.trim()) warn('empty_task', `Step '${task.id}' has no description.`, target);
    if (!task.expected_output?.trim()) warn('empty_output', `Step '${task.id}' does not say what it produces.`, target);
  }
  for (const cycle of findCycles(spec)) {
    if (cycle.length > 2) error('cycle', `Steps wait for each other in a loop: ${cycle.join(' → ')}.`, nodeKey.task(cycle[0]));
  }
  if (tasks.length > 0 && tasks.every((t) => (t.depends_on ?? []).length > 0)) {
    warn('no_entry', 'Every step waits for another one, so no step can start.');
  }
  for (const agent of agents) {
    const target = nodeKey.agent(agent.id);
    for (const toolId of new Set(agent.tools ?? [])) {
      if (!toolIds.has(toolId)) error('unknown_tool', `Agent '${agent.id}' uses unknown tool '${toolId}'.`, target);
    }
    if (new Set(agent.tools ?? []).size !== (agent.tools ?? []).length) warn('duplicate_tool_use', `Agent '${agent.id}' lists the same tool twice.`, target);
    if (!agent.role?.trim()) warn('empty_role', `Agent '${agent.id}' has no role.`, target);
    if (!tasks.some((t) => t.agent_id === agent.id)) warn('idle_agent', `Agent '${agent.id}' performs no step.`, target);
  }
  for (const toolId of spec.permissions?.require_approval ?? []) {
    if (!toolIds.has(toolId)) error('unknown_approval', `Approval is required for unknown tool '${toolId}'.`);
  }

  // ── tools (what the runtime on this server checks before it accepts the agent) ──
  const runnable = spec.framework === RUNNABLE_FRAMEWORK;
  const permissions = permissionsOf(spec);
  const used = new Set(agents.flatMap((a) => a.tools ?? []));
  for (const tool of tools) {
    const target = nodeKey.tool(tool.id);
    const entry = catalog.find((c) => c.name === tool.template);
    if (runnable) {
      if (!entry) {
        error('unknown_template', `Tool '${tool.id}' uses '${tool.template}', which is not in this server's tool catalogue.`, target);
      } else {
        if (entry.network && !permissions.network) error('network', `Tool '${tool.id}' reaches the network, but network access is not granted.`, target);
        if (entry.writes && !permissions.external_write) error('external_write', `Tool '${tool.id}' changes outside systems, but that is not granted.`, target);
        if (entry.needs_knowledge && !spec.knowledge?.enabled) error('knowledge', `Tool '${tool.id}' needs documents, but answering from documents is off.`, target);
        if (tool.template === 'send_webhook') {
          const env = String(tool.inputs?.url_env ?? 'WEBHOOK_URL').trim();
          if (!ENV_NAME.test(env)) error('webhook_env', `Tool '${tool.id}': 'url_env' must be an upper-case variable name such as WEBHOOK_URL.`, target);
        }
      }
    }
    if (!used.has(tool.id)) warn('unused_tool', `Tool '${tool.id}' is declared but no agent uses it.`, target);
  }
  return issues;
}

export function countIssues(issues: Issue[]): { errors: number; warnings: number } {
  return {
    errors: issues.filter((i) => i.level === 'error').length,
    warnings: issues.filter((i) => i.level === 'warning').length,
  };
}

/** Issues grouped by the node they are about. */
export function issuesByTarget(issues: Issue[]): Map<string, Issue[]> {
  const map = new Map<string, Issue[]>();
  for (const issue of issues) {
    if (!issue.target) continue;
    map.set(issue.target, [...(map.get(issue.target) ?? []), issue]);
  }
  return map;
}
