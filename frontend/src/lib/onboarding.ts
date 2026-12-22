// The optional getting-started checklist: every step is ticked from the account's real state
// (its model connections, agents and runs), never from a guess. Hiding it is remembered per
// account on this device, and it can be shown again from Settings → General.

import { projectPath } from './navigation';

export interface OnboardingInput {
  /** Model connections the account can use (OllaBridge included). */
  connections: number;
  agents: { id: string; runnable: boolean; connection_id?: string | null }[];
  /** Whether the account has any run at all (chat, run, test or API call). */
  hasRun: boolean;
}

export interface OnboardingStep {
  id: 'model' | 'agent' | 'chat';
  title: string;
  detail: string;
  done: boolean;
  action: { label: string; to: string };
}

export function onboardingSteps({ connections, agents, hasRun }: OnboardingInput): OnboardingStep[] {
  const chatty = agents.find((a) => a.runnable && a.connection_id);
  return [
    {
      id: 'model',
      title: 'Connect an AI model',
      detail: 'OllaBridge, a model on your computer, or any OpenAI-compatible endpoint.',
      done: connections > 0,
      action: { label: 'Configure model', to: '/settings/models' },
    },
    {
      id: 'agent',
      title: 'Create your first agent',
      detail: 'Describe the job in a sentence or two, or start from a template.',
      done: agents.length > 0,
      action: { label: 'Create agent', to: '/create' },
    },
    {
      id: 'chat',
      title: 'Talk to your agent',
      detail: 'Send it a message, run it, or test it. Every run is kept in History.',
      done: hasRun,
      action: chatty ? { label: 'Message your agent', to: projectPath(chatty.id, 'chat') } : { label: 'Run an agent', to: '/run' },
    },
  ];
}

export const onboardingKey = (userId: string) => `ag.onboarding.hidden.${userId}`;

export function onboardingHidden(userId: string | undefined): boolean {
  if (!userId) return true;
  try {
    return window.localStorage.getItem(onboardingKey(userId)) === '1';
  } catch {
    return false;
  }
}

export function setOnboardingHidden(userId: string, hidden: boolean): void {
  try {
    if (hidden) window.localStorage.setItem(onboardingKey(userId), '1');
    else window.localStorage.removeItem(onboardingKey(userId));
  } catch {
    /* storage unavailable: the choice lasts for this page only */
  }
}
