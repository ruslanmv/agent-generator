import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { onboardingHidden, onboardingKey, onboardingSteps, setOnboardingHidden } from './onboarding';

/** In-memory stand-in for window.localStorage (TEST DOUBLE): unit tests run without a browser. */
const memory = new Map<string, string>();
const localStorageDouble = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
  clear: () => memory.clear(),
};

describe('getting-started checklist', () => {
  beforeAll(() => vi.stubGlobal('window', { localStorage: localStorageDouble }));
  afterAll(() => vi.unstubAllGlobals());
  afterEach(() => memory.clear());

  it('ticks steps from the real account state only', () => {
    const empty = onboardingSteps({ connections: 0, agents: [], hasRun: false });
    expect(empty.map((s) => [s.id, s.done])).toEqual([
      ['model', false],
      ['agent', false],
      ['chat', false],
    ]);
    const going = onboardingSteps({ connections: 1, agents: [{ id: 'a1', runnable: true, connection_id: 'c1' }], hasRun: false });
    expect(going.map((s) => s.done)).toEqual([true, true, false]);
    // The next step opens the agent that can chat now.
    expect(going[2].action).toEqual({ label: 'Message your agent', to: '/projects/a1/chat' });
    const noChat = onboardingSteps({ connections: 1, agents: [{ id: 'a2', runnable: false }], hasRun: false });
    expect(noChat[2].action.to).toBe('/run');
    expect(onboardingSteps({ connections: 1, agents: [{ id: 'a1', runnable: true }], hasRun: true }).every((s) => s.done)).toBe(true);
  });

  it('remembers hiding per account, and can be shown again', () => {
    expect(onboardingHidden('u1')).toBe(false);
    setOnboardingHidden('u1', true);
    expect(onboardingHidden('u1')).toBe(true);
    expect(onboardingHidden('u2')).toBe(false);
    expect(memory.get(onboardingKey('u1'))).toBe('1');
    setOnboardingHidden('u1', false);
    expect(onboardingHidden('u1')).toBe(false);
    // No account: nothing to show.
    expect(onboardingHidden(undefined)).toBe(true);
  });
});
