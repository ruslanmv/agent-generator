// New-agent defaults from the account preferences (GET /api/v1/preferences → new_agent).
//
// They pre-fill what a *new* agent starts from: the model choice, the planner and the
// limits of a freshly drafted specification. They are never applied to an agent that
// already exists — its specification only changes when its owner saves a new version.
// `null` (or a missing field) means "no preference": the drafted value is kept.

import type { NewAgentDefaults, PreferencesOut } from '@/api/settings';
import type { Spec } from '@/api/types';
import type { ModelChoice } from '@/components/ModelPicker';
import { knowledgeOf, limitsOf } from './spec-edit';

export interface AccountPreferences {
  new_agent: NewAgentDefaults;
  ui: { landing: 'auto' | 'projects' | 'create'; default_developer_mode: boolean };
  shortcuts: { sequences: boolean };
}

export const DEFAULT_PREFERENCES: AccountPreferences = {
  new_agent: {
    framework: null,
    connection_id: null,
    model: null,
    planner: 'auto',
    max_steps: null,
    max_tool_calls: null,
    timeout_seconds: null,
    memory_turns: null,
    knowledge_top_k: null,
  },
  ui: { landing: 'auto', default_developer_mode: false },
  shortcuts: { sequences: true },
};

/** Fill every section, so callers never deal with optional fields. */
export function normalizePreferences(out: Partial<PreferencesOut> | null | undefined): AccountPreferences {
  return {
    new_agent: { ...DEFAULT_PREFERENCES.new_agent, ...(out?.new_agent ?? {}) },
    ui: { ...DEFAULT_PREFERENCES.ui, ...(out?.ui ?? {}) },
    shortcuts: { ...DEFAULT_PREFERENCES.shortcuts, ...(out?.shortcuts ?? {}) },
  };
}

/** The model picker's starting value for a new agent (empty when there is no default). */
export function initialModelChoice(defaults: NewAgentDefaults | null | undefined): ModelChoice {
  return { connectionId: defaults?.connection_id ?? '', model: defaults?.connection_id ? defaults.model ?? '' : '' };
}

const set = (value: number | null | undefined): value is number => typeof value === 'number';

/**
 * Apply the defaults to a freshly drafted specification (a plan the user has not saved
 * yet). Returns a new object; the model is not touched — it comes from the model picker,
 * which starts from `initialModelChoice`.
 */
export function applyNewAgentDefaults(spec: Spec, defaults: NewAgentDefaults | null | undefined): Spec {
  if (!defaults) return spec;
  const next = JSON.parse(JSON.stringify(spec)) as Spec;
  if (defaults.framework) next.framework = defaults.framework;
  if (set(defaults.max_steps) || set(defaults.max_tool_calls) || set(defaults.timeout_seconds)) {
    const limits = limitsOf(next);
    next.limits = {
      max_steps: set(defaults.max_steps) ? defaults.max_steps : limits.max_steps,
      max_tool_calls: set(defaults.max_tool_calls) ? defaults.max_tool_calls : limits.max_tool_calls,
      timeout_seconds: set(defaults.timeout_seconds) ? defaults.timeout_seconds : limits.timeout_seconds,
    };
  }
  if (set(defaults.memory_turns)) {
    next.memory = { conversation: next.memory?.conversation ?? true, max_turns: defaults.memory_turns };
  }
  if (set(defaults.knowledge_top_k)) {
    next.knowledge = { ...knowledgeOf(next), top_k: defaults.knowledge_top_k };
  }
  return next;
}
