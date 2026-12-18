import { describe, expect, it } from 'vitest';
import type { Spec } from '@/api/types';
import { deriveGraph, edgeKey } from './derive';
import {
  addAgent,
  addCatalogTool,
  addTask,
  connect,
  connectProblem,
  disconnect,
  dropReference,
  edgeRemovalProblem,
  moveTask,
  reassignTasks,
  removeNode,
  removeNodeProblem,
  removeTask,
  renameId,
  setDependencies,
  setToolApproval,
  wouldCycle,
} from './edit';
import { TEST_CATALOG, testSpec } from './graph.testkit';
import { snakeId, uniqueId, idProblem } from './ids';
import { validateSpec } from './validate';

const unwrap = (r: { ok: true; spec: Spec } | { ok: false; reason: string }): Spec => {
  if (!r.ok) throw new Error(r.reason);
  return r.spec;
};
const catalogTool = (name: string) => TEST_CATALOG.find((t) => t.name === name)!;

describe('ids', () => {
  it('makes unique snake_case ids', () => {
    expect(snakeId('Write the Report!')).toBe('write_the_report');
    expect(snakeId('42 things', 'step')).toBe('step_42_things');
    expect(snakeId('', 'agent')).toBe('agent');
    expect(uniqueId('step', ['step', 'step_2'])).toBe('step_3');
    expect(idProblem('Bad Id', [])).not.toBeNull();
    expect(idProblem('taken', ['taken'])).not.toBeNull();
    expect(idProblem('fine_id', ['other'])).toBeNull();
  });
});

describe('graph edits', () => {
  it('adds steps, agents and catalogue tools with valid unique ids', () => {
    const base = testSpec();
    const t = addTask(base, { after: 'review', agentId: 'writer' });
    expect(t.id).toBe('new_step');
    expect(t.spec.tasks.at(-1)).toMatchObject({ id: 'new_step', agent_id: 'writer', depends_on: ['review'] });
    expect(addTask(t.spec).id).toBe('new_step_2');
    const a = addAgent(base);
    expect(a.spec.agents.at(-1)).toMatchObject({ id: 'new_agent', tools: [], llm_override: null });
    expect(base.tasks).toHaveLength(3); // never mutated
  });

  it('derives permissions from the catalogue when a tool is added or removed', () => {
    const base = testSpec({ tools: [], permissions: { network: false, external_write: false, require_approval: [] } });
    base.agents[0] = { ...base.agents[0], tools: [] };
    const added = addCatalogTool(base, catalogTool('send_webhook'), TEST_CATALOG, ['writer']);
    expect(added.id).toBe('send_webhook');
    expect(added.spec.permissions).toMatchObject({ network: true, external_write: true });
    expect(added.spec.agents.find((a) => a.id === 'writer')?.tools).toEqual(['send_webhook']);
    const docs = addCatalogTool(added.spec, catalogTool('knowledge_search'), TEST_CATALOG);
    expect(docs.spec.knowledge?.enabled).toBe(true);
    const removed = unwrap(removeNode(added.spec, 'tool:send_webhook', TEST_CATALOG));
    expect(removed.permissions).toMatchObject({ network: false, external_write: false });
    expect(removed.agents.every((a) => !(a.tools ?? []).includes('send_webhook'))).toBe(true);
    expect(() => addCatalogTool(base, { ...catalogTool('calculator'), name: 'shell' }, TEST_CATALOG)).toThrow();
  });

  it('keeps a second instance of a template under a new id', () => {
    const once = addCatalogTool(testSpec(), catalogTool('web_search'), TEST_CATALOG, ['writer']);
    expect(once.id).toBe('web_search_2');
  });

  it('removes a step and lets its dependents inherit its prerequisites', () => {
    const spec = unwrap(removeTask(testSpec(), 'write'));
    expect(spec.tasks.map((t) => t.id)).toEqual(['research', 'review']);
    expect(spec.tasks[1].depends_on).toEqual(['research']);
    expect(validateSpec(spec, TEST_CATALOG).filter((i) => i.level === 'error')).toEqual([]);
  });

  it('refuses removals that would leave the spec invalid', () => {
    const spec = testSpec();
    expect(removeNodeProblem(spec, 'agent:writer')).toMatch(/Assign/);
    expect(removeNodeProblem(spec, 'input')).not.toBeNull();
    expect(removeNodeProblem(spec, 'model')).not.toBeNull();
    const single = testSpec({ tasks: [testSpec().tasks[0]] });
    expect(removeNodeProblem(single, 'task:research')).toMatch(/at least one step/);
    const idle = addAgent(spec);
    expect(unwrap(removeNode(idle.spec, `agent:${idle.id}`, TEST_CATALOG)).agents).toHaveLength(2);
  });

  it('connects by meaning: step → step, agent ↔ step, agent ↔ tool', () => {
    const spec = testSpec();
    const dep = unwrap(connect(spec, 'task:research', 'task:review'));
    expect(dep.tasks[2].depends_on).toEqual(['write', 'research']);
    const assign = unwrap(connect(spec, 'task:write', 'agent:researcher'));
    expect(assign.tasks[1].agent_id).toBe('researcher');
    const give = unwrap(connect(spec, 'tool:web_search', 'agent:writer'));
    expect(give.agents[1].tools).toEqual(['web_search']);
  });

  it('refuses loops and meaningless connections with a reason', () => {
    const spec = testSpec();
    expect(connectProblem(spec, 'task:review', 'task:research')).toMatch(/loop/);
    expect(connectProblem(spec, 'task:research', 'task:write')).toMatch(/already/);
    expect(connectProblem(spec, 'input', 'task:write')).toMatch(/input/);
    expect(connectProblem(spec, 'model', 'agent:writer')).toMatch(/model/);
    expect(connectProblem(spec, 'agent:writer', 'agent:researcher')).not.toBeNull();
    expect(connectProblem(spec, 'tool:web_search', 'task:write')).toMatch(/agents/);
    expect(wouldCycle(spec, 'research', 'review')).toBe(true);
    expect(wouldCycle(spec, 'review', 'research')).toBe(false);
  });

  it('sets dependencies only without loops or unknown steps', () => {
    const spec = testSpec();
    expect(setDependencies(spec, 'research', ['review']).ok).toBe(false);
    expect(setDependencies(spec, 'write', ['ghost']).ok).toBe(false);
    expect(unwrap(setDependencies(spec, 'review', ['research', 'research'])).tasks[2].depends_on).toEqual(['research']);
  });

  it('removes dependency and tool edges; explains the automatic ones', () => {
    const spec = testSpec();
    const graph = deriveGraph(spec);
    const find = (key: string) => graph.edges.find((e) => e.key === key)!;
    const noDep = unwrap(disconnect(spec, find(edgeKey('depends', 'task:research', 'task:write'))));
    expect(noDep.tasks[1].depends_on).toEqual([]);
    const noTool = unwrap(disconnect(spec, find(edgeKey('uses', 'agent:researcher', 'tool:web_search'))));
    expect(noTool.agents[0].tools).toEqual([]);
    expect(edgeRemovalProblem(find(edgeKey('start', 'input', 'task:research')))).toMatch(/automatic/);
    expect(disconnect(spec, find(edgeKey('performs', 'agent:writer', 'task:write'))).ok).toBe(false);
  });

  it('renames ids everywhere they are referenced', () => {
    let spec = setToolApproval(testSpec(), 'web_search', true);
    spec = unwrap(renameId(spec, 'tool', 'web_search', 'search'));
    expect(spec.tools?.[0].id).toBe('search');
    expect(spec.agents[0].tools).toEqual(['search']);
    expect(spec.permissions?.require_approval).toEqual(['search']);
    spec = unwrap(renameId(spec, 'task', 'write', 'draft'));
    expect(spec.tasks[2].depends_on).toEqual(['draft']);
    spec = unwrap(renameId(spec, 'agent', 'writer', 'author'));
    expect(spec.tasks.filter((t) => t.agent_id === 'author')).toHaveLength(2);
    expect(renameId(spec, 'agent', 'author', 'researcher').ok).toBe(false);
    expect(renameId(spec, 'agent', 'author', 'Not Snake').ok).toBe(false);
    expect(validateSpec(spec, TEST_CATALOG).filter((i) => i.level === 'error')).toEqual([]);
  });

  it('fixes dangling references', () => {
    const spec = testSpec();
    spec.tasks[1] = { ...spec.tasks[1], agent_id: 'ghost', depends_on: ['research', 'nowhere'] };
    spec.agents[1] = { ...spec.agents[1], tools: ['lost'] };
    spec.permissions = { network: true, external_write: false, require_approval: ['lost'] };
    let fixed = unwrap(dropReference(spec, 'task:nowhere'));
    fixed = unwrap(dropReference(fixed, 'tool:lost'));
    fixed = unwrap(reassignTasks(fixed, 'ghost', 'writer'));
    expect(fixed.tasks[1]).toMatchObject({ agent_id: 'writer', depends_on: ['research'] });
    expect(fixed.agents[1].tools).toEqual([]);
    expect(fixed.permissions?.require_approval).toEqual([]);
    expect(validateSpec(fixed, TEST_CATALOG).filter((i) => i.level === 'error')).toEqual([]);
    expect(dropReference(spec, 'task:research').ok).toBe(false);
    expect(dropReference(spec, 'agent:ghost').ok).toBe(false);
    expect(reassignTasks(spec, 'ghost', 'nobody').ok).toBe(false);
  });

  it('reorders steps', () => {
    const spec = moveTask(testSpec(), 'review', -1);
    expect(spec.tasks.map((t) => t.id)).toEqual(['research', 'review', 'write']);
    expect(moveTask(spec, 'research', -1)).toBe(spec);
  });
});
