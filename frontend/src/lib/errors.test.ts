import { describe, expect, it } from 'vitest';
import { EXPLAINED_CODES, friendlyError } from './errors';

describe('friendly errors', () => {
  it('explains a missing model and points at the fix', () => {
    expect(friendlyError('model_not_configured')).toEqual({
      title: 'Connect an AI model to run your agent.',
      hint: undefined,
      action: { label: 'Configure model', to: '/settings/models' },
    });
    // On an agent's page the fix is that agent's own model choice.
    expect(friendlyError('model_not_configured', 'a1')?.action).toEqual({ label: 'Configure model', to: '/projects/a1/settings' });
  });

  it('leaves unknown codes to the server message', () => {
    expect(friendlyError('something_new')).toBeNull();
    expect(friendlyError(null)).toBeNull();
    expect(friendlyError(undefined)).toBeNull();
    // Validation problems are listed field by field, so they keep the server's own text.
    expect(friendlyError('validation_failed')).toBeNull();
  });

  it('never suggests switching to another model on its own', () => {
    for (const code of EXPLAINED_CODES) {
      const f = friendlyError(code)!;
      expect(f.title.length).toBeGreaterThan(10);
      expect(`${f.title} ${f.hint ?? ''}`).not.toMatch(/switched|fell back|fallback|instead we/i);
      if (f.action) expect(f.action.to.startsWith('/')).toBe(true);
    }
  });
});
