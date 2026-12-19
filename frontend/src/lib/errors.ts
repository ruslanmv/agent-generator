// Plain-language explanations for the error codes the server returns, with the next step.
//
// The server's own message, its error code and the request id are never replaced: the error
// components show this explanation first and keep the original under "Technical details".
// A code that is not listed here is shown as the server sent it. Nothing here retries,
// switches models or hides a failure.

import { projectPath } from './navigation';

export interface FriendlyError {
  /** One sentence: what went wrong, in plain words. */
  title: string;
  /** What the reader can do about it, when that is not obvious from the action. */
  hint?: string;
  /** Where to fix it. */
  action?: { label: string; to: string };
}

type Entry = Omit<FriendlyError, 'action'> & { action?: (agentId: string | null) => FriendlyError['action'] };

const MODEL_SETTINGS = '/settings/models';
/** The agent's own model choice when the error happened on an agent's page, else Settings → AI models. */
const configureModel = (agentId: string | null) => ({
  label: 'Configure model',
  to: agentId ? projectPath(agentId, 'settings') : MODEL_SETTINGS,
});
const modelSettings = () => ({ label: 'AI model settings', to: MODEL_SETTINGS });

const ENTRIES: Record<string, Entry> = {
  model_not_configured: { title: 'Connect an AI model to run your agent.', action: configureModel },
  model_required: { title: 'Choose an AI model first.', action: configureModel },
  connection_not_found: {
    title: "The AI model connection this needs doesn't exist any more.",
    hint: 'Choose another model.',
    action: configureModel,
  },
  model_not_found: { title: "That AI model isn't available from this connection.", hint: 'Choose another model.', action: configureModel },
  provider_auth_failed: {
    title: "The AI model provider didn't accept this connection's credentials.",
    hint: 'Update the API key or pairing of the connection.',
    action: modelSettings,
  },
  provider_rate_limited: { title: 'The AI model provider is limiting requests right now.', hint: 'Wait a moment, then try again.' },
  provider_unavailable: { title: 'The AI model provider had a problem.', hint: 'Try again in a moment.', action: modelSettings },
  provider_unreachable: {
    title: "The AI model couldn't be reached.",
    hint: 'Check that the model server is running and reachable, then try again.',
    action: modelSettings,
  },
  provider_timeout: {
    title: "The AI model didn't answer in time.",
    hint: 'A local model can be slow to start: try again, or choose a smaller model.',
  },
  provider_bad_request: { title: 'The AI model provider rejected the request.', hint: 'Check the connection and the model name.', action: modelSettings },
  provider_bad_response: { title: 'The AI model returned an answer that could not be used.', hint: 'Try again, or choose another model.' },
  ollabridge_unreachable: {
    title: "OllaBridge couldn't be reached.",
    hint: 'Check that OllaBridge is running, then look for it again.',
    action: modelSettings,
  },
  ollabridge_failed: { title: "OllaBridge couldn't complete the request.", action: modelSettings },
  tools_unsupported: {
    title: "This AI model can't use tools.",
    hint: 'Choose a model that supports tool calling, or turn the tools off.',
    action: configureModel,
  },
  planner_invalid_output: {
    title: "The AI model didn't return a usable agent design.",
    hint: 'Try again, describe the job differently, or choose "Keyword rules only" under Advanced options.',
  },
  execution_disabled: { title: 'Running agents is turned off on this server.', hint: 'You can still design agents and download their code.' },
  rate_limited: { title: 'Too many requests in a short time.', hint: 'Wait a moment, then try again.' },
  too_many_active_runs: { title: 'Too many runs at the same time.', hint: 'Wait for one to finish, then try again.' },
  agent_limit_reached: { title: 'You have reached the number of agents this server allows.', hint: 'Delete an agent you no longer need.' },
  connection_limit_reached: { title: 'You have reached the number of model connections this server allows.', hint: 'Remove one you no longer use.', action: modelSettings },
  input_too_long: { title: 'This message is too long for the agent.', hint: 'Shorten it and send it again.' },
  authentication_required: { title: 'Your session has ended.', hint: 'Sign in again to continue.' },
  network_error: { title: "Can't reach the server.", hint: 'Check your connection and try again.' },
  agent_has_no_version: { title: "This agent doesn't have a saved version yet.", hint: 'Create or approve its design first.' },
};

/** The explanation for an error code, or null to show the server's message as it is. */
export function friendlyError(code: string | null | undefined, agentId: string | null = null): FriendlyError | null {
  const entry = code ? ENTRIES[code] : undefined;
  if (!entry) return null;
  return { title: entry.title, hint: entry.hint, action: entry.action?.(agentId) };
}

/** The codes with an explanation (for tests and documentation). */
export const EXPLAINED_CODES = Object.keys(ENTRIES);
