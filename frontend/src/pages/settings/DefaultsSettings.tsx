// Defaults for new agents: the model, framework, planner, limits, memory and document
// search a new agent starts from. Saved to the account. Existing agents keep their
// specification and model — nothing here rewrites them.

import { useCallback, useState } from 'react';
import type { FrameworkId, NewAgentDefaults } from '@/api/settings';
import { ModelPicker, type ModelChoice } from '@/components/ModelPicker';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { InlineError, Notice } from '@/components/ui/feedback';
import { Segmented, Select } from '@/components/ui/forms';
import { Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { DEFAULT_PREFERENCES, initialModelChoice, type AccountPreferences } from '@/lib/new-agent-defaults';
import { useCapabilities } from '@/lib/session';
import { tokens } from '@/styles/tokens';
import { PreferencesGate, SettingRow } from './common';
import { useSavePreferences } from './useSavePreferences';

type Planner = NewAgentDefaults['planner'];
type NumberField = 'max_steps' | 'max_tool_calls' | 'timeout_seconds' | 'memory_turns' | 'knowledge_top_k';

const FRAMEWORK_NAMES: Record<string, string> = {
  langgraph: 'LangGraph',
  crewai: 'CrewAI',
  crewai_flow: 'CrewAI Flow',
  react: 'ReAct',
  watsonx_orchestrate: 'watsonx Orchestrate',
};

/** Bounds match the specification; `fallback` is the value a draft gets without a default. */
const NUMBERS: { id: NumberField; label: string; hint: string; min: number; max: number; fallback: number }[] = [
  { id: 'max_steps', label: 'Model turns per task', hint: 'Stops a task that loops.', min: 1, max: 50, fallback: 8 },
  { id: 'max_tool_calls', label: 'Tool calls per run', hint: 'Upper bound on tool use in one run.', min: 0, max: 200, fallback: 16 },
  { id: 'timeout_seconds', label: 'Time limit (seconds)', hint: 'Wall-clock limit for one run.', min: 5, max: 3600, fallback: 300 },
  { id: 'memory_turns', label: 'Conversation memory', hint: 'Earlier turns sent to the model in a chat (0 = none).', min: 0, max: 200, fallback: 20 },
  { id: 'knowledge_top_k', label: 'Passages per document search', hint: 'Used when the agent answers from your documents.', min: 1, max: 20, fallback: 4 },
];

export function DefaultsSettings() {
  return (
    <div className="ag-stack" style={{ gap: 20, maxWidth: 860 }}>
      <Notice>
        These values are where a <b>new</b> agent starts. Agents you already have keep their specification and model: changing a default never
        rewrites an existing agent or switches its model.
      </Notice>
      <PreferencesGate>{(account) => <DefaultsForm account={account} />}</PreferencesGate>
    </div>
  );
}

function DefaultsForm({ account }: { account: AccountPreferences }) {
  const capabilities = useCapabilities();
  const toast = useToast();
  const { update, saving, error } = useSavePreferences();
  const [draft, setDraft] = useState<NewAgentDefaults>(account.new_agent);
  const [choice, setChoice] = useState<ModelChoice>(() => initialModelChoice(account.new_agent));
  const [text, setText] = useState<Record<NumberField, string>>(() => {
    const out = {} as Record<NumberField, string>;
    for (const n of NUMBERS) out[n.id] = draft[n.id] == null ? '' : String(draft[n.id]);
    return out;
  });
  const onChoice = useCallback((c: ModelChoice) => setChoice(c), []);
  const runMax = capabilities.limits.run_timeout_seconds;

  const problems: Partial<Record<NumberField, string>> = {};
  for (const n of NUMBERS) {
    const raw = text[n.id].trim();
    if (!raw) continue;
    const value = Number(raw);
    const max = n.id === 'timeout_seconds' ? Math.min(n.max, runMax) : n.max;
    if (!Number.isInteger(value) || value < n.min || value > max) problems[n.id] = `A whole number from ${n.min} to ${max}.`;
  }
  const valid = Object.keys(problems).length === 0;

  const save = async () => {
    const numbers = Object.fromEntries(NUMBERS.map((n) => [n.id, text[n.id].trim() ? Number(text[n.id]) : null])) as Record<NumberField, number | null>;
    const next: NewAgentDefaults = {
      ...draft,
      ...numbers,
      connection_id: choice.connectionId || null,
      model: choice.connectionId ? choice.model.trim() || null : null,
    };
    if (await update((p) => ({ ...p, new_agent: next }))) toast('Defaults saved');
  };

  const clear = () => {
    setDraft(DEFAULT_PREFERENCES.new_agent);
    setChoice({ connectionId: '', model: '', explicitNone: true });
    setText({ max_steps: '', max_tool_calls: '', timeout_seconds: '', memory_turns: '', knowledge_top_k: '' });
  };

  return (
    <>
      <Panel title="Model">
        <div className="ag-stack" style={{ gap: 10 }}>
          <ModelPicker value={choice} onChange={onChoice} allowNone noneLabel="No default — choose for each agent" />
          <div className="ag-small">Create and starter templates pre-select this connection and model. You can still choose another one for each agent.</div>
        </div>
      </Panel>

      <Panel title="Design">
        <div className="ag-stack" style={{ gap: 18 }}>
          <SettingRow label="Framework" htmlFor="def-framework" hint="Only LangGraph agents run on this server; the others are generated for export.">
            <Select
              id="def-framework"
              value={draft.framework ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, framework: (e.target.value || null) as FrameworkId | null }))}
            >
              <option value="">No preference (LangGraph, as drafted)</option>
              {capabilities.frameworks.map((f) => (
                <option key={f.id} value={f.id}>
                  {FRAMEWORK_NAMES[f.id] ?? f.id} — {f.support === 'run' ? 'runs here and exports' : 'export only'}
                </option>
              ))}
            </Select>
          </SettingRow>
          <SettingRow label="Drafting" hint="How Create turns your description into a specification.">
            <Segmented<Planner>
              label="Drafting"
              value={draft.planner}
              onChange={(planner) => setDraft((d) => ({ ...d, planner }))}
              options={[
                { id: 'auto', label: 'Automatic' },
                { id: 'model', label: 'With the model' },
                { id: 'rules', label: 'From keywords' },
              ]}
            />
            <div className="ag-small" style={{ marginTop: 6 }}>
              {draft.planner === 'auto' && 'Designed by the chosen model when there is one, otherwise drafted from keywords — and Create says which.'}
              {draft.planner === 'model' && 'Always designed by the chosen model. If the model fails you see the error; it never falls back to keywords.'}
              {draft.planner === 'rules' && 'Drafted from keywords in your description, without calling a model.'}
            </div>
          </SettingRow>
        </div>
      </Panel>

      <Panel title="Limits, memory and documents">
        <div className="ag-small" style={{ marginBottom: 14 }}>Leave a field empty to keep the value the draft or template comes with (shown in grey).</div>
        <div className="ag-stack" style={{ gap: 14 }}>
          {NUMBERS.map((n) => {
            const max = n.id === 'timeout_seconds' ? Math.min(n.max, runMax) : n.max;
            return (
              <SettingRow key={n.id} label={n.label} htmlFor={`def-${n.id}`} hint={n.hint}>
                <Input
                  id={`def-${n.id}`}
                  type="number"
                  inputMode="numeric"
                  min={n.min}
                  max={max}
                  step={1}
                  value={text[n.id]}
                  placeholder={String(Math.min(n.fallback, max))}
                  aria-invalid={problems[n.id] ? true : undefined}
                  aria-describedby={problems[n.id] ? `def-${n.id}-error` : undefined}
                  onChange={(e) => setText((t) => ({ ...t, [n.id]: e.target.value }))}
                  style={{ maxWidth: 160 }}
                />
                {problems[n.id] && (
                  <div id={`def-${n.id}-error`} style={{ marginTop: 4, fontSize: 12, color: tokens.err }} role="alert">{problems[n.id]}</div>
                )}
              </SettingRow>
            );
          })}
          <div className="ag-small">This server stops every run after {runMax} seconds, whatever an agent asks for.</div>
        </div>
      </Panel>

      <div className="ag-row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <Button variant="primary" onClick={() => void save()} disabled={!valid || saving}>
          {saving ? 'Saving…' : 'Save defaults'}
        </Button>
        <Button variant="ghost" onClick={clear} disabled={saving}>Clear all</Button>
        <span className="ag-small">Clearing takes effect when you save.</span>
      </div>
      <InlineError error={error} />
    </>
  );
}
