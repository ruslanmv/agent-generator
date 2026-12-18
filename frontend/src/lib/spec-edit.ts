// Editing a specification in the browser. Every change returns a new object; the
// backend validates the result again before anything is saved.
//
// Permissions are derived from the tool catalogue (least privilege): the agent may reach
// the network only if one of its tools needs it, and may change external systems only if
// one of its tools does. The UI shows these permissions; it never grants more.

import type { CatalogTool, Spec, SpecTool } from '@/api/types';

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

type Full<K extends keyof Spec> = NonNullable<Spec[K]>;

// The engine's defaults (agent_generator.domain.project_spec), used when a section is absent.
export const llmOf = (spec: Spec): Full<'llm'> => ({
  provider: 'watsonx',
  model: 'meta-llama/llama-3-3-70b-instruct',
  temperature: 0,
  max_tokens: 1024,
  ...spec.llm,
});
export const limitsOf = (spec: Spec): Full<'limits'> => ({ max_steps: 8, max_tool_calls: 16, timeout_seconds: 300, ...spec.limits });
export const permissionsOf = (spec: Spec): Full<'permissions'> => ({ network: false, external_write: false, require_approval: [], ...spec.permissions });
export const knowledgeOf = (spec: Spec): Full<'knowledge'> => ({ enabled: false, top_k: 4, ...spec.knowledge });

export function toolEntries(spec: Spec): SpecTool[] {
  return spec.tools ?? [];
}

export function catalogEntry(catalog: CatalogTool[], tool: SpecTool): CatalogTool | undefined {
  return catalog.find((entry) => entry.name === tool.template);
}

/** Re-derive permissions from the declared tools (mutates and returns `spec`; pass a copy). */
export function recompute(spec: Spec, catalog: CatalogTool[]): Spec {
  const used = toolEntries(spec)
    .map((tool) => catalogEntry(catalog, tool))
    .filter((entry): entry is CatalogTool => Boolean(entry));
  const ids = new Set(toolEntries(spec).map((tool) => tool.id));
  const permissions = permissionsOf(spec);
  spec.permissions = {
    ...permissions,
    network: used.some((entry) => entry.network),
    external_write: used.some((entry) => entry.writes),
    require_approval: (permissions.require_approval ?? []).filter((id) => ids.has(id)),
  };
  if (used.some((entry) => entry.needs_knowledge)) {
    spec.knowledge = { ...knowledgeOf(spec), enabled: true };
  }
  return spec;
}

export function hasTool(spec: Spec, template: string): boolean {
  return toolEntries(spec).some((tool) => tool.template === template);
}

/** Add a catalogue tool and give it to every agent in the specification. */
export function addTool(spec: Spec, tool: CatalogTool, catalog: CatalogTool[]): Spec {
  if (hasTool(spec, tool.name)) return spec;
  const next = clone(spec);
  let id = tool.name;
  const taken = new Set(toolEntries(next).map((t) => t.id));
  for (let n = 2; taken.has(id); n += 1) id = `${tool.name}_${n}`;
  next.tools = [...toolEntries(next), { id, template: tool.name, inputs: {} }];
  next.agents = next.agents.map((agent) => ({ ...agent, tools: [...(agent.tools ?? []), id] }));
  return recompute(next, catalog);
}

/** Remove every use of a catalogue tool. */
export function removeTool(spec: Spec, template: string, catalog: CatalogTool[]): Spec {
  const next = clone(spec);
  const removed = new Set(toolEntries(next).filter((t) => t.template === template).map((t) => t.id));
  next.tools = toolEntries(next).filter((t) => !removed.has(t.id));
  next.agents = next.agents.map((agent) => ({ ...agent, tools: (agent.tools ?? []).filter((id) => !removed.has(id)) }));
  return recompute(next, catalog);
}

/** Turn answering from uploaded documents on or off (adds/removes document search). */
export function setKnowledge(spec: Spec, enabled: boolean, catalog: CatalogTool[]): Spec {
  let next = clone(spec);
  if (enabled) {
    next.knowledge = { ...knowledgeOf(next), enabled: true };
    const search = catalog.find((entry) => entry.name === 'knowledge_search');
    if (search) next = addTool(next, search, catalog);
  } else {
    for (const entry of catalog.filter((e) => e.needs_knowledge)) next = removeTool(next, entry.name, catalog);
    next.knowledge = { ...knowledgeOf(next), enabled: false };
  }
  return recompute(next, catalog);
}

/** Ask before a tool runs (always on for tools the catalogue marks as sensitive). */
export function setApproval(spec: Spec, toolId: string, required: boolean): Spec {
  const next = clone(spec);
  const current = new Set(next.permissions?.require_approval ?? []);
  if (required) current.add(toolId);
  else current.delete(toolId);
  next.permissions = { ...permissionsOf(next), require_approval: [...current] };
  return next;
}

export function needsApproval(spec: Spec, tool: SpecTool, entry?: CatalogTool): boolean {
  return Boolean(entry?.requires_approval) || (spec.permissions?.require_approval ?? []).includes(tool.id);
}

export function setModel(spec: Spec, model: string): Spec {
  const next = clone(spec);
  next.llm = { ...llmOf(next), model };
  return next;
}

export function patch<K extends keyof Spec>(spec: Spec, key: K, value: Spec[K]): Spec {
  const next = clone(spec);
  next[key] = value;
  return next;
}

/** A display name from the specification's kebab-case name. */
export function displayName(spec: Spec): string {
  return spec.name
    .split('-')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'agent'
  );
}
