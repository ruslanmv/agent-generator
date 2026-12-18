// The creation draft, kept in session storage so a reload does not lose work. Nothing is
// sent to the server for storage until "Create agent".

import type { Plan, Spec } from '@/api/types';
import type { ModelChoice } from '@/components/ModelPicker';

export const DRAFT_KEY = 'ag.create.draft';

export type StepId = 'describe' | 'framework' | 'team' | 'tools' | 'safety' | 'review';

/** Steps after the description, in order. */
export const WIZARD_STEPS: { id: Exclude<StepId, 'describe'>; label: string; title: string }[] = [
  { id: 'framework', label: 'Framework', title: 'Framework and structure' },
  { id: 'team', label: 'Agents & tasks', title: 'Agents and tasks' },
  { id: 'tools', label: 'Tools & memory', title: 'Tools, documents and memory' },
  { id: 'safety', label: 'Safety & limits', title: 'Safety and limits' },
  { id: 'review', label: 'Review', title: 'Review your agent' },
];

/** Display names for the deployment targets the framework catalogue reports. */
export const CLOUD_LABELS: Record<string, string> = {
  aws: 'AWS',
  azure: 'Microsoft Azure',
  gcp: 'Google Cloud',
  ibm: 'IBM Cloud',
  on_prem: 'On-premises',
};

export interface Draft {
  prompt: string;
  choice: ModelChoice;
  planner: 'auto' | 'model' | 'rules';
  plan: Plan | null;
  spec: Spec | null;
  name: string;
  step: StepId;
  /** Account defaults (Settings → Defaults) were offered to this draft once. */
  defaultsSeeded?: boolean;
  /** What the account defaults changed in the drafted specification, for the review. */
  appliedDefaults?: string[];
}

const EMPTY: Draft = {
  prompt: '',
  choice: { connectionId: '', model: '' },
  planner: 'auto',
  plan: null,
  spec: null,
  name: '',
  step: 'describe',
};

export function loadDraft(): Draft {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    if (raw) {
      const saved = { ...EMPTY, ...(JSON.parse(raw) as Partial<Draft>) };
      // Drafts saved before steps existed open at the review.
      if (!('step' in (JSON.parse(raw) as object))) saved.step = saved.spec ? 'review' : 'describe';
      if (!saved.spec || !saved.plan) saved.step = 'describe';
      return saved;
    }
  } catch {
    /* ignore a corrupt draft */
  }
  return EMPTY;
}

export function saveDraft(draft: Draft): void {
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    /* storage full or unavailable */
  }
}

export function clearDraft(): void {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    /* unavailable */
  }
}
