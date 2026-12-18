import { describe, expect, it } from 'vitest';
import type { Spec } from '@/api/types';
import type { FrameworkEntry } from '@/api/studio';
import {
  addAgent,
  addTask,
  applyPattern,
  canMoveTask,
  detectPattern,
  moveTask,
  patternBlocker,
  removeAgent,
  removeTask,
  setAgentTool,
  setDependency,
  setDeploymentTarget,
  setFramework,
  structureProblems,
} from './spec-structure';

function spec(taskCount = 3): Spec {
  return {
    name: 'demo',
    description: 'Demo',
    framework: 'langgraph',
    artifact_mode: 'code_only',
    agents: [{ id: 'a', role: 'Researcher', goal: 'Find things', backstory: '', tools: ['web'] }],
    tasks: Array.from({ length: taskCount }, (_, i) => ({
      id: `t${i + 1}`,
      description: `Task ${i + 1}`,
      agent_id: 'a',
      expected_output: 'Text',
      depends_on: i === 0 ? [] : [`t${i}`],
    })),
    tools: [
      { id: 'web', template: 'web_search', inputs: {} },
      { id: 'calc', template: 'calculator', inputs: {} },
    ],
  } as Spec;
}

const entry = (over: Partial<FrameworkEntry>): FrameworkEntry =>
  ({
    id: 'crewai',
    spec_id: 'crewai',
    name: 'CrewAI',
    vendor: '',
    philosophy: 'pipeline',
    summary: '',
    risk: '',
    support: 'export',
    artifact_modes: ['code_only', 'yaml_only'],
    tool_templates: true,
    mcp_wrapper: false,
    clouds: [],
    cloud_note: '',
    ...over,
  }) as FrameworkEntry;

describe('patterns', () => {
  it('detects and applies the three runnable structures', () => {
    expect(detectPattern(spec(1))).toBe('single');
    expect(detectPattern(spec(3))).toBe('sequential');
    const parallel = applyPattern(spec(3), 'parallel');
    expect(parallel.tasks.map((t) => t.depends_on)).toEqual([[], [], ['t1', 't2']]);
    expect(detectPattern(parallel)).toBe('parallel');
    expect(detectPattern(applyPattern(parallel, 'sequential'))).toBe('sequential');
  });

  it('refuses a pattern the step count cannot express', () => {
    expect(patternBlocker(spec(2), 'parallel')).toMatch(/three steps/);
    expect(patternBlocker(spec(2), 'single')).toMatch(/2 steps/);
    const original = spec(2);
    expect(applyPattern(original, 'parallel')).toBe(original);
  });

  it('calls any other graph custom', () => {
    const s = spec(3);
    s.tasks[2].depends_on = ['t1'];
    expect(detectPattern(s)).toBe('custom');
  });
});

describe('framework', () => {
  it('keeps only options the new framework supports', () => {
    const s = { ...spec(), artifact_mode: 'code_and_yaml', runtime: { mcp_wrapper: true } } as Spec;
    const next = setFramework(s, entry({}));
    expect(next.framework).toBe('crewai');
    expect(next.artifact_mode).toBe('code_only');
    expect(next.runtime?.mcp_wrapper).toBe(false);
  });

  it('never selects a framework without a generator', () => {
    const s = spec();
    expect(setFramework(s, entry({ id: 'autogen', spec_id: null, support: 'unavailable' }))).toBe(s);
  });

  it('stores the deployment target as metadata and clears it', () => {
    const tagged = setDeploymentTarget(spec(), 'azure');
    expect(tagged.metadata).toEqual({ deployment_target: 'azure' });
    expect(setDeploymentTarget(tagged, '').metadata).toEqual({});
  });
});

describe('agents and tasks', () => {
  it('adds agents with unique ids and only removes unused ones', () => {
    let s = addAgent(spec(), 'Researcher');
    expect(s.agents.map((a) => a.id)).toEqual(['a', 'researcher']);
    s = addAgent(s, 'Researcher');
    expect(s.agents.map((a) => a.id)).toEqual(['a', 'researcher', 'researcher_2']);
    expect(removeAgent(s, 'a')).toBe(s); // still assigned to tasks
    expect(removeAgent(s, 'researcher').agents).toHaveLength(2);
  });

  it('gives tools to agents in catalogue order', () => {
    const s = setAgentTool(spec(), 'a', 'calc', true);
    expect(s.agents[0].tools).toEqual(['web', 'calc']);
    expect(setAgentTool(s, 'a', 'web', false).agents[0].tools).toEqual(['calc']);
  });

  it('appends a step after the last one and cleans dependencies on removal', () => {
    let s = addTask(spec(2), 'a');
    expect(s.tasks[2]).toMatchObject({ id: 'step', depends_on: ['t2'] });
    s = removeTask(s, 't2');
    expect(s.tasks.map((t) => t.depends_on)).toEqual([[], []]);
    expect(removeTask(spec(1), 't1').tasks).toHaveLength(1);
  });

  it('only accepts dependencies on earlier steps', () => {
    const s = spec(3);
    expect(setDependency(s, 't1', 't3', true)).toBe(s);
    expect(setDependency(s, 't3', 't1', true).tasks[2].depends_on).toEqual(['t1', 't2']);
  });

  it('refuses moves that would put a step before its prerequisite', () => {
    const s = spec(3);
    expect(canMoveTask(s, 't2', -1)).toBe(false);
    const free = applyPattern(spec(3), 'parallel');
    expect(moveTask(free, 't2', -1).tasks.map((t) => t.id)).toEqual(['t2', 't1', 't3']);
    expect(canMoveTask(free, 't3', -1)).toBe(false);
  });

  it('lists missing roles, goals and step text', () => {
    const s = addAgent(spec(1), 'Helper');
    s.tasks[0].expected_output = ' ';
    expect(structureProblems(s)).toEqual(['Agent "Helper" needs a goal.', 'Step 1 needs an expected result.']);
  });
});
