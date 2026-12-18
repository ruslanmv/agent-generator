import { describe, expect, it } from 'vitest';
import { TEST_CATALOG, testSpec } from './graph.testkit';
import { countIssues, findCycles, issuesByTarget, validateSpec } from './validate';

const codes = (spec: ReturnType<typeof testSpec>) => validateSpec(spec, TEST_CATALOG).map((i) => `${i.level}:${i.code}`);

describe('validateSpec', () => {
  it('accepts a valid spec without errors or warnings', () => {
    expect(validateSpec(testSpec(), TEST_CATALOG)).toEqual([]);
  });

  it('reports unknown agent, task and tool references (ProjectSpec.validate_references)', () => {
    const spec = testSpec();
    spec.tasks[1] = { ...spec.tasks[1], agent_id: 'ghost', depends_on: ['nowhere'] };
    spec.agents[0] = { ...spec.agents[0], tools: ['web_search', 'lost'] };
    spec.permissions = { network: true, external_write: false, require_approval: ['nope'] };
    const issues = validateSpec(spec, TEST_CATALOG);
    expect(issues.filter((i) => i.level === 'error').map((i) => i.code)).toEqual(
      expect.arrayContaining(['unknown_agent', 'unknown_task', 'unknown_tool', 'unknown_approval']),
    );
    expect(issuesByTarget(issues).get('task:write')?.map((i) => i.code)).toEqual(['unknown_agent', 'unknown_task']);
  });

  it('finds dependency loops, including self-dependency', () => {
    const spec = testSpec();
    spec.tasks[0] = { ...spec.tasks[0], depends_on: ['review'] };
    expect(findCycles(spec)).toHaveLength(1);
    expect(codes(spec)).toContain('error:cycle');
    expect(codes(spec)).toContain('warning:no_entry');
    const self = testSpec();
    self.tasks[0] = { ...self.tasks[0], depends_on: ['research'] };
    expect(codes(self)).toContain('error:self_dependency');
  });

  it('reports duplicate ids, empty ids and unsafe tool ids', () => {
    const spec = testSpec();
    spec.tasks.push({ ...spec.tasks[0] });
    spec.agents.push({ ...spec.agents[1], id: '' });
    spec.tools = [...(spec.tools ?? []), { id: 'bad id', template: 'calculator', inputs: {} }];
    spec.agents[0] = { ...spec.agents[0], tools: ['web_search', 'bad id'] };
    const c = codes(spec);
    expect(c).toContain('error:duplicate_task');
    expect(c).toContain('error:empty_id');
    expect(c).toContain('error:tool_id');
  });

  it('requires at least one agent and one task', () => {
    const c = codes(testSpec({ agents: [], tasks: [] }));
    expect(c).toContain('error:no_agents');
    expect(c).toContain('error:no_tasks');
  });

  it('mirrors the runtime tool checks for LangGraph agents only', () => {
    const spec = testSpec({ permissions: { network: false, external_write: false, require_approval: [] } });
    spec.tools = [...(spec.tools ?? []), { id: 'mystery', template: 'not_in_catalogue', inputs: {} }];
    spec.agents[0] = { ...spec.agents[0], tools: ['web_search', 'mystery'] };
    expect(codes(spec)).toEqual(expect.arrayContaining(['error:network', 'error:unknown_template']));
    expect(codes({ ...spec, framework: 'crewai' })).not.toContain('error:network');
  });

  it('checks the webhook variable name and the knowledge switch', () => {
    const spec = testSpec({ permissions: { network: true, external_write: true, require_approval: [] } });
    spec.tools = [
      ...(spec.tools ?? []),
      { id: 'notify', template: 'send_webhook', inputs: { url_env: 'lower-case' } },
      { id: 'docs', template: 'knowledge_search', inputs: {} },
    ];
    spec.agents[1] = { ...spec.agents[1], tools: ['notify', 'docs'] };
    const c = codes(spec);
    expect(c).toContain('error:webhook_env');
    expect(c).toContain('error:knowledge');
  });

  it('checks numeric ranges', () => {
    const spec = testSpec({ limits: { max_steps: 0, max_tool_calls: 16, timeout_seconds: 300 }, llm: { provider: 'openai', model: 'm', temperature: 3, max_tokens: 1024.5 } });
    const issues = validateSpec(spec, TEST_CATALOG).filter((i) => i.code === 'range');
    expect(issues).toHaveLength(3);
    expect(issues.some((i) => i.target === 'model')).toBe(true);
  });

  it('warns about idle agents, unused tools and missing text', () => {
    const spec = testSpec();
    spec.agents.push({ id: 'idle', role: '', goal: '', backstory: '', tools: [], llm_override: null });
    spec.tools = [...(spec.tools ?? []), { id: 'calculator', template: 'calculator', inputs: {} }];
    spec.tasks[2] = { ...spec.tasks[2], description: ' ', expected_output: '' };
    const c = codes(spec);
    expect(c).toEqual(expect.arrayContaining(['warning:idle_agent', 'warning:empty_role', 'warning:unused_tool', 'warning:empty_task', 'warning:empty_output']));
    expect(countIssues(validateSpec(spec, TEST_CATALOG)).errors).toBe(0);
  });
});
