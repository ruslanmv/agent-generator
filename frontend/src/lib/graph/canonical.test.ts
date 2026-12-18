import { describe, expect, it } from 'vitest';
import type { Spec } from '@/api/types';
import { canonicalJson, normalizeSpec, pythonFloat, sameSpec, specHash } from './canonical';

// Expected hashes were produced by the Python engine (ProjectSpec.model_validate + spec_hash)
// for exactly these inputs. If the engine's schema changes, regenerate them there.
const MINIMAL = {
  name: 'demo-agent',
  description: 'Answers questions',
  framework: 'langgraph',
  agents: [{ id: 'helper', role: 'Helper', goal: 'Help' }],
  tasks: [{ id: 'answer', description: 'Answer', agent_id: 'helper', expected_output: 'An answer' }],
} as unknown as Spec;

const RICH = {
  name: 'research-desk',
  description: 'Résumé "quoted" — ünïcode 日本語\nnew line\ttab',
  framework: 'langgraph',
  metadata: { z: 'last', a: 'first' },
  llm: { provider: 'openai', model: 'gpt-4o-mini', temperature: 0.7, max_tokens: 2048 },
  agents: [
    { id: 'researcher', role: 'Researcher', goal: 'Find facts', backstory: '', tools: ['web_search', 'calculator'] },
    { id: 'writer', role: 'Writer', goal: 'Write', llm_override: 'gpt-4o' },
  ],
  tasks: [
    { id: 'research', description: 'Research', agent_id: 'researcher', expected_output: 'Notes' },
    { id: 'write', description: 'Write it up', agent_id: 'writer', expected_output: 'Report', depends_on: ['research'] },
  ],
  tools: [
    { id: 'web_search', template: 'web_search' },
    { id: 'calculator', template: 'calculator', inputs: { b: '2', a: '1' } },
  ],
  instructions: 'Be brief.\u0001',
  permissions: { network: true, external_write: false, require_approval: ['web_search'] },
  limits: { max_steps: 5, max_tool_calls: 10, timeout_seconds: 120 },
  knowledge: { enabled: false, top_k: 6 },
  memory: { conversation: false, max_turns: 0 },
} as unknown as Spec;

const TEMP_ONE = {
  name: 't',
  description: 'd',
  framework: 'crewai',
  llm: { temperature: 1 },
  agents: [{ id: 'a', role: 'r', goal: 'g' }],
  tasks: [{ id: 't', description: 'd', agent_id: 'a', expected_output: 'o' }],
} as unknown as Spec;

describe('canonical spec', () => {
  it('matches the engine hash for a minimal spec (defaults filled in)', async () => {
    expect(await specHash(MINIMAL)).toBe('sha256:577ea22e60f241eee88ac2d032c3e7e0dc38eca56ae0bc6e82ef14a0eef41f23');
  });

  it('matches the engine hash with unicode, escapes, sorted maps and a float temperature', async () => {
    expect(await specHash(RICH)).toBe('sha256:96dd2c1643078928d1f13ee0e10581f92a4a3b302dee9c08f660f6fdb39c49ec');
  });

  it('writes an integral temperature as a Python float', async () => {
    expect(canonicalJson(TEMP_ONE)).toContain('"temperature": 1.0');
    expect(await specHash(TEMP_ONE)).toBe('sha256:454e96b9e916f9a97d961de963cd2c4addc94603391139579eae6d6452fac676');
  });

  it('drops unknown keys and ignores key order', () => {
    const noisy = { ...MINIMAL, extra: 1, agents: [{ goal: 'Help', role: 'Helper', id: 'helper', junk: true }] } as unknown as Spec;
    expect(sameSpec(noisy, MINIMAL)).toBe(true);
    expect('extra' in (normalizeSpec(noisy) as unknown as Record<string, unknown>)).toBe(false);
  });

  it('notices a semantic change', () => {
    const changed = { ...MINIMAL, tasks: [{ ...MINIMAL.tasks[0], description: 'Answer well' }] } as Spec;
    expect(sameSpec(changed, MINIMAL)).toBe(false);
  });

  it('formats floats like Python repr', () => {
    expect(pythonFloat(0)).toBe('0.0');
    expect(pythonFloat(2)).toBe('2.0');
    expect(pythonFloat(0.7)).toBe('0.7');
    expect(pythonFloat(0.1 + 0.2)).toBe('0.30000000000000004');
    expect(pythonFloat(0.00001)).toBe('1e-05');
    expect(pythonFloat(1.5e-7)).toBe('1.5e-07');
    expect(pythonFloat(1e16)).toBe('1e+16');
  });
});
