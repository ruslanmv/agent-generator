import { describe, expect, it } from 'vitest';
import type { Spec } from '@/api/types';
import { toCsv } from './csv';
import { applyNewAgentDefaults, DEFAULT_PREFERENCES, initialModelChoice, normalizePreferences } from './new-agent-defaults';
import { namesLocalhost, normalizePairingCode, pairingCodeProblem, pairingState, withLoopbackAddress } from './pairing';

const spec = (): Spec =>
  ({
    name: 'helper',
    version: '1.0',
    template_tier: 'production',
    artifact_mode: 'code_only',
    instructions: '',
    description: 'A helper',
    framework: 'langgraph',
    llm: { provider: 'openai-compatible', model: 'm1', temperature: 0, max_tokens: 256 },
    agents: [{ id: 'a', role: 'A', goal: 'g', backstory: '', tools: [] }],
    tasks: [{ id: 't', description: 'd', agent_id: 'a', expected_output: 'o', depends_on: [] }],
    limits: { max_steps: 8, max_tool_calls: 16, timeout_seconds: 300 },
  }) as Spec;

describe('new-agent defaults', () => {
  it('leave a draft unchanged when nothing is set', () => {
    const draft = spec();
    expect(applyNewAgentDefaults(draft, DEFAULT_PREFERENCES.new_agent)).toEqual(draft);
    expect(applyNewAgentDefaults(draft, null)).toBe(draft);
  });

  it('apply only the values that are set and never touch the model or the input', () => {
    const draft = spec();
    const next = applyNewAgentDefaults(draft, {
      ...DEFAULT_PREFERENCES.new_agent,
      framework: 'crewai',
      model: 'other',
      connection_id: 'c1',
      max_steps: 3,
      memory_turns: 4,
      knowledge_top_k: 7,
    });
    expect(next.framework).toBe('crewai');
    expect(next.limits).toEqual({ max_steps: 3, max_tool_calls: 16, timeout_seconds: 300 });
    expect(next.memory).toEqual({ conversation: true, max_turns: 4 });
    expect(next.knowledge).toEqual({ enabled: false, top_k: 7 });
    expect(next.llm?.model).toBe('m1');
    expect(draft.framework).toBe('langgraph');
    expect(draft.limits?.max_steps).toBe(8);
  });

  it('start the model picker from the saved default only when it has a connection', () => {
    expect(initialModelChoice({ ...DEFAULT_PREFERENCES.new_agent, connection_id: 'c1', model: 'm' })).toEqual({ connectionId: 'c1', model: 'm' });
    expect(initialModelChoice({ ...DEFAULT_PREFERENCES.new_agent, model: 'm' })).toEqual({ connectionId: '', model: '' });
    expect(initialModelChoice(null)).toEqual({ connectionId: '', model: '' });
  });

  it('fill missing sections from the defaults', () => {
    const prefs = normalizePreferences({ ui: { landing: 'create', default_developer_mode: true }, notices: [] });
    expect(prefs.ui.landing).toBe('create');
    expect(prefs.new_agent.planner).toBe('auto');
    expect(prefs.shortcuts.sequences).toBe(true);
  });
});

describe('OllaBridge pairing', () => {
  it('accepts hyphenated, spaced and compact codes', () => {
    expect(normalizePairingCode(' ABCD-1234 ')).toBe('ABCD1234');
    expect(normalizePairingCode('abcd 12 34')).toBe('abcd1234');
    expect(pairingCodeProblem('ABCD-1234')).toBeNull();
    expect(pairingCodeProblem('')).not.toBeNull();
    expect(pairingCodeProblem('AB-CD')).toBeNull();
    expect(pairingCodeProblem('ABC')).not.toBeNull();
    expect(pairingCodeProblem('ABCD_1234')).not.toBeNull();
    expect(pairingCodeProblem('A'.repeat(17))).not.toBeNull();
  });

  it('derives the state from the last test only', () => {
    const tested = (ok: boolean, auth: 'pass' | 'fail') => ({
      last_test: {
        ok,
        model: null,
        models: [],
        tested_at: '2026-01-01T00:00:00Z',
        checks: [{ id: 'authentication' as const, label: 'Authentication', status: auth, detail: '' }],
      },
    });
    expect(pairingState({ last_test: null })).toBe('untested');
    expect(pairingState(tested(true, 'pass'))).toBe('working');
    expect(pairingState(tested(false, 'fail'))).toBe('expired');
    expect(pairingState(tested(false, 'pass'))).toBe('error');
  });

  it('spots a localhost gateway address and offers the IPv4 loopback', () => {
    expect(namesLocalhost('http://localhost:11435')).toBe(true);
    expect(namesLocalhost('HTTP://LocalHost/v1')).toBe(true);
    expect(namesLocalhost('http://localhost')).toBe(true);
    expect(namesLocalhost('http://127.0.0.1:11435')).toBe(false);
    expect(namesLocalhost('http://localhost.example.com:11435')).toBe(false);
    expect(namesLocalhost('http://mylocalhost:11435')).toBe(false);
    expect(withLoopbackAddress('http://localhost:11435')).toBe('http://127.0.0.1:11435');
    expect(withLoopbackAddress('https://localhost/v1')).toBe('https://127.0.0.1/v1');
    expect(withLoopbackAddress('http://gateway.lan:11435')).toBe('http://gateway.lan:11435');
  });
});

describe('CSV export', () => {
  it('quotes separators and neutralises formulas', () => {
    const csv = toCsv([{ a: 'x,y', b: '=SUM(1)', c: null }, { a: 'he said "hi"', b: 2, c: 'line\nbreak' }], ['a', 'b', 'c']);
    expect(csv).toBe('a,b,c\r\n"x,y",\'=SUM(1),\r\n"he said ""hi""",2,"line\nbreak"\r\n');
  });
});
