// Create: describe the job → (customize step by step) → review → create the agent.
//
// The draft is planned by the chosen model (or, if the user picks no model, by simple
// keyword rules — and the screen says so). The fast path goes straight from the
// description to the review; every step stays one click away. Nothing is saved until
// "Create agent"; the specification shown is exactly the one stored as version 1, and the
// preview is generated from it by the same code that creates the agent.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import type { NewAgentDefaults } from '@/api/settings';
import type { Spec } from '@/api/types';
import { studio } from '@/api/studio';
import { ModelPicker, type ModelChoice } from '@/components/ModelPicker';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { InlineError, Notice, Spinner } from '@/components/ui/feedback';
import { Field, Select } from '@/components/ui/forms';
import { Page, Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { projectPath } from '@/lib/navigation';
import { usePrefs } from '@/lib/prefs';
import { useCapabilities } from '@/lib/session';
import { displayName, setModel } from '@/lib/spec-edit';
import { applyNewAgentDefaults, initialModelChoice } from '@/lib/new-agent-defaults';
import { usePreferences } from '@/lib/preferences';
import { useProjects } from '@/lib/project-context';
import { setFramework } from '@/lib/spec-structure';
import { useAsync, useAction } from '@/lib/useAsync';
import { useDocumentTitle } from '@/lib/use-document-title';
import { tokens } from '@/styles/tokens';
import { WIZARD_STEPS, clearDraft, loadDraft, saveDraft, type Draft, type StepId } from './draft';
import { FrameworkStep } from './FrameworkStep';
import { ReviewStep } from './ReviewStep';
import { SafetyStep } from './SafetyStep';
import { TeamStep } from './TeamStep';
import { ToolsStep } from './ToolsStep';
import './wizard.css';

/**
 * Starting points: each fills the box with a description the user can edit before drafting.
 * Each uses only what agents can really do here: web search, uploaded documents (TXT, MD,
 * PDF, CSV) with sources, chat, and exact CSV aggregates computed by code.
 */
const SUGGESTIONS = [
  { label: 'Research assistant', prompt: 'Research a topic on the web and write a short briefing with numbered sources.' },
  {
    label: 'Customer support assistant',
    prompt: 'Answer customer questions from the help-center articles I upload, say which article each answer comes from, and ask me before promising refunds.',
  },
  {
    label: 'Document assistant',
    prompt: 'Read the documents I upload, summarize each one, and answer questions about them, naming the document each answer comes from.',
  },
  {
    label: 'Code reviewer',
    prompt: 'Review code I paste into the chat: point out bugs, risky patterns and missing tests, and suggest clearer names.',
  },
  {
    label: 'Data analyst',
    prompt: 'Answer questions about the CSV spreadsheets I upload: totals, averages and breakdowns by column, computed exactly, and say which table each answer comes from.',
  },
];

const STAGES = [
  { id: 'describe', label: 'Describe' },
  { id: 'review', label: 'Review' },
  { id: 'use', label: 'Use' },
] as const;

/** Where creating an agent stands: describe it, review the draft, then use the agent. */
function CreateStages({ current }: { current: 'describe' | 'review' }) {
  const at = STAGES.findIndex((s) => s.id === current);
  return (
    <ol className="ag-create-stages" aria-label="Creating an agent">
      {STAGES.map((s, i) => (
        <li key={s.id} aria-current={i === at ? 'step' : undefined} data-done={i < at || undefined}>
          <span className="ag-create-stage-num" aria-hidden="true">
            {i < at ? <Icon name="check" size={10} /> : i + 1}
          </span>
          {s.label}
          {i < at && <span className="ag-sr-only"> (done)</span>}
        </li>
      ))}
    </ol>
  );
}

type Update = (change: Partial<Draft>) => void;

/**
 * Apply the account's new-agent defaults to a freshly drafted specification and say what
 * changed. A default framework goes through the catalogue, so options it does not
 * support (such as an artifact format) are adjusted the same way as in the wizard.
 */
async function withAccountDefaults(
  spec: Spec,
  defaults: NewAgentDefaults | undefined,
): Promise<{ spec: Spec; applied: string[] }> {
  if (!defaults) return { spec, applied: [] };
  let next = applyNewAgentDefaults(spec, { ...defaults, framework: null });
  const applied: string[] = [];
  if (JSON.stringify(next.limits) !== JSON.stringify(spec.limits)) applied.push('limits per run');
  if (JSON.stringify(next.memory) !== JSON.stringify(spec.memory)) applied.push('memory');
  if (JSON.stringify(next.knowledge) !== JSON.stringify(spec.knowledge)) applied.push('passages per document search');
  if (defaults.framework && defaults.framework !== spec.framework) {
    const entry = (await studio.frameworks()).frameworks.find((f) => f.spec_id === defaults.framework);
    if (entry) {
      next = setFramework(next, entry);
      applied.push(`framework (${entry.name})`);
    }
  }
  return { spec: next, applied };
}

export function CreatePage() {
  const [draft, setDraft] = useState<Draft>(loadDraft);
  const update = useCallback<Update>((change) => setDraft((d) => ({ ...d, ...change })), []);
  useEffect(() => saveDraft(draft), [draft]);

  // Offer the account's new-agent defaults once per draft, never over the user's own choice.
  const { status, preferences } = usePreferences();
  useEffect(() => {
    if (status !== 'ready' || !preferences || draft.defaultsSeeded) return;
    const untouched = !draft.plan && !draft.choice.connectionId && !draft.choice.model;
    const defaults = preferences.new_agent;
    update({
      defaultsSeeded: true,
      ...(untouched ? { choice: initialModelChoice(defaults), planner: defaults.planner ?? 'auto' } : {}),
    });
  }, [status, preferences, draft.defaultsSeeded, draft.plan, draft.choice, update]);
  useDocumentTitle('Create');

  if (!draft.plan || !draft.spec || draft.step === 'describe') return <Describe draft={draft} update={update} />;
  return <Wizard draft={draft} update={update} />;
}

function Describe({ draft, update }: { draft: Draft; update: Update }) {
  const { developer } = usePrefs();
  // Account defaults are applied to the drafted spec, so drafting waits until they are
  // known; if they cannot be loaded, the page says the draft starts without them.
  const { status: defaultsStatus, preferences } = usePreferences();
  const onChoice = useCallback((choice: ModelChoice) => update({ choice }), [update]);
  const hasDraft = Boolean(draft.plan && draft.spec);
  const usesModel = Boolean(draft.choice.connectionId && draft.choice.model);
  // "auto" picks the model when one is chosen; a fixed planner (Developer mode, or the
  // account default) is sent as is, and the server reports an error rather than switching.
  const planner = draft.planner === 'auto' ? (usesModel ? 'model' : 'rules') : draft.planner;
  const plan = useAction(async () => {
    const result = await agents.plan({
      prompt: draft.prompt.trim(),
      planner,
      connection_id: draft.choice.connectionId || null,
      model: draft.choice.model || null,
    });
    let spec = result.spec;
    if (usesModel && spec.llm?.model !== draft.choice.model) spec = setModel(spec, draft.choice.model);
    const { spec: withDefaults, applied } = await withAccountDefaults(spec, preferences?.new_agent);
    update({ plan: result, spec: withDefaults, name: displayName(withDefaults), step: 'review', appliedDefaults: applied });
  });
  const canSubmit =
    draft.prompt.trim().length >= 8 &&
    !plan.busy &&
    defaultsStatus !== 'loading' &&
    (!draft.choice.connectionId || Boolean(draft.choice.model));

  const [modelOpen, setModelOpen] = useState(false);
  const promptBox = useRef<HTMLTextAreaElement>(null);
  const modelLabel = draft.choice.connectionId
    ? draft.choice.model
      ? draft.choice.model
      : 'choose a model'
    : 'none, draft from keywords';
  const applySuggestion = (prompt: string) => {
    update({ prompt });
    // Put the cursor at the end, so the example can be edited straight away.
    requestAnimationFrame(() => {
      const box = promptBox.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
  };

  return (
    <Page width={760}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) void plan.run();
        }}
        className="ag-create"
      >
        <header className="ag-create-head">
          <CreateStages current="describe" />
          <h1 className="ag-create-title">What would you like to build?</h1>
          <p className="ag-create-lead">Describe your AI agent and we&apos;ll help you create it. You review it before anything is saved.</p>
        </header>

        {hasDraft && (
          <Notice
            title="You have a draft in progress"
            action={
              <Button size="sm" variant="ghost" onClick={() => update({ step: 'review' })}>
                Back to the draft
              </Button>
            }
          >
            Drafting again replaces it.
          </Notice>
        )}

        <div className="ag-create-composer">
          <label htmlFor="prompt" className="ag-sr-only">Describe your agent</label>
          <textarea
            id="prompt"
            ref={promptBox}
            className="ag-create-input"
            rows={4}
            maxLength={8000}
            placeholder="Describe your agent…"
            value={draft.prompt}
            onChange={(e) => update({ prompt: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && canSubmit) {
                e.preventDefault();
                void plan.run();
              }
            }}
            aria-describedby="ag-create-help"
          />
          <div className="ag-create-bar">
            <button
              type="button"
              className="ag-create-chip"
              aria-expanded={modelOpen}
              aria-controls="ag-create-model"
              aria-label={`Model: ${modelLabel}. ${modelOpen ? 'Hide' : 'Change'} model`}
              onClick={() => setModelOpen(!modelOpen)}
            >
              <Icon name="llm" size={14} />
              <span className="ag-truncate">{modelLabel}</span>
              <Icon name="chev-d" size={12} />
            </button>
            <Button type="submit" variant="primary" disabled={!canSubmit} aria-busy={plan.busy || undefined}>
              {plan.busy ? 'Drafting…' : defaultsStatus === 'loading' ? 'Loading your defaults…' : 'Create agent'} <Icon name="arrow" size={14} />
            </Button>
          </div>
        </div>
        <p id="ag-create-help" className="ag-create-help">
          A sentence or two is enough: what the agent does, what it works from, and what it should ask you first.
        </p>

        <div id="ag-create-model" className="ag-create-model" hidden={!modelOpen}>
          <ModelPicker value={draft.choice} onChange={onChoice} allowNone preferOllaBridge />
        </div>
        {!draft.choice.connectionId && (
          <div className="ag-small" role="note">
            Without a model, the draft is made from keywords in your description — no AI is used for it. You can still edit it, and choose a model to run the agent later.{' '}
            {!modelOpen && (
              <button type="button" className="ag-link" style={{ background: 'none', border: 0, padding: 0, font: 'inherit', cursor: 'pointer' }} onClick={() => setModelOpen(true)}>
                Choose a model
              </button>
            )}
            {!modelOpen && ' or '}
            <Link to="/settings/models" className="ag-link">{modelOpen ? 'Connect a model in Settings' : 'connect one in Settings'}</Link>.
          </div>
        )}

        <div className="ag-create-suggestions" role="group" aria-label="Examples to start from">
          {SUGGESTIONS.map((s) => (
            <button key={s.label} type="button" className="ag-create-suggestion" onClick={() => applySuggestion(s.prompt)} title={s.prompt}>
              {s.label}
            </button>
          ))}
        </div>

        {/* In both modes: collapsed unless a non-default planner is set, so it is never hidden. */}
        <details className="ag-create-advanced" open={draft.planner !== 'auto' ? true : undefined}>
          <summary>Advanced options</summary>
          <div className="ag-stack" style={{ paddingTop: 12 }}>
            <Field
              label="Planner"
              htmlFor="ag-create-planner"
              hint="Auto uses the model when one is chosen, otherwise keyword rules. There is no silent fallback: if the model fails, you see the error. Your default is in Settings → Defaults."
            >
              <Select id="ag-create-planner" value={draft.planner} onChange={(e) => update({ planner: e.target.value as Draft['planner'] })}>
                <option value="auto">Auto</option>
                <option value="model">Model only</option>
                <option value="rules">Keyword rules only</option>
              </Select>
            </Field>
            <div className="ag-small">
              The framework, team, tools and permissions are set in the next stage: review the draft, or choose <b>Customize step by step</b> there.
              {developer ? '' : ' Advanced mode also shows the specification and ids.'}
            </div>
          </div>
        </details>

        {defaultsStatus === 'error' && (
          <div className="ag-small" role="status">
            Your new-agent defaults (Settings → Defaults) could not be loaded, so this draft starts without them.
          </div>
        )}
        {plan.busy && (
          <div className="ag-create-progress" role="status">
            <Spinner />
            {usesModel ? `Drafting your agent with ${draft.choice.model}. A local model can take a minute.` : 'Drafting your agent from keyword rules…'}
          </div>
        )}
        <InlineError error={plan.error} />
        <div className="ag-create-foot">
          <Link to="/marketplace" className="ag-link">
            Or start from a template <Icon name="arrow" size={12} />
          </Link>
        </div>
      </form>
    </Page>
  );
}

function Wizard({ draft, update }: { draft: Draft; update: Update }) {
  const capabilities = useCapabilities();
  const { developer } = usePrefs();
  const navigate = useNavigate();
  const projects = useProjects();
  const toast = useToast();
  const catalogue = useAsync(() => studio.frameworks(), []);
  const plan = draft.plan!;
  const spec = draft.spec!;
  const step = draft.step as Exclude<StepId, 'describe'>;
  const index = WIZARD_STEPS.findIndex((s) => s.id === step);
  const current = WIZARD_STEPS[index] ?? WIZARD_STEPS[WIZARD_STEPS.length - 1];
  const framework = useMemo(() => catalogue.data?.frameworks.find((f) => f.spec_id === spec.framework), [catalogue.data, spec.framework]);
  const heading = useRef<HTMLHeadingElement>(null);

  const setSpec = useCallback((next: typeof spec) => update({ spec: next }), [update]);
  const goTo = useCallback((next: StepId) => update({ step: next }), [update]);
  const onChoice = useCallback(
    (choice: ModelChoice) => update({ choice, spec: choice.model ? setModel(spec, choice.model) : spec }),
    [update, spec],
  );

  useEffect(() => {
    // Move focus to the step heading so keyboard and screen-reader users land on the new step.
    heading.current?.focus({ preventScroll: false });
    window.scrollTo({ top: 0 });
    // On narrow screens the step bar scrolls sideways: keep the current step in view.
    document.querySelector('.ag-wizard-steps [aria-current="step"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [step]);

  const create = useAction(async () => {
    const agent = await agents.create({
      spec,
      name: draft.name.trim() || null,
      connection_id: draft.choice.connectionId || null,
      planner: plan.planner,
    });
    clearDraft();
    toast('Agent created');
    void projects.reload();
    // Use: straight to Chat when the agent can run now; otherwise its overview says what is next.
    navigate(projectPath(agent.id, agent.runnable && agent.connection_id ? 'chat' : ''));
  });

  const identity = (
    <Panel title="Name and model">
      <div className="ag-stack">
        <Field label="Name" htmlFor="agent-name">
          <Input id="agent-name" value={draft.name} maxLength={80} onChange={(e) => update({ name: e.target.value })} />
        </Field>
        <ModelPicker value={draft.choice} onChange={onChoice} allowNone noneLabel="Choose later" />
      </div>
    </Panel>
  );

  return (
    <Page width={980}>
      <CreateStages current="review" />
      <div className="ag-eyebrow" style={{ marginBottom: 10 }}>Create an agent</div>
      <h1 ref={heading} tabIndex={-1} className="ag-h2" style={{ margin: '0 0 6px', outline: 'none' }}>
        {current.title}
      </h1>
      <p className="ag-body" style={{ margin: '0 0 18px', color: tokens.ink3 }}>
        {step === 'review'
          ? 'Check what it will do and what it may access. Nothing is saved until you create it.'
          : 'Changes apply to the draft right away. Nothing is saved until you create the agent.'}
      </p>

      <nav aria-label="Creation steps">
        <ol className="ag-wizard-steps">
          <li>
            <button type="button" onClick={() => goTo('describe')}>
              <span className="ag-wizard-num" aria-hidden>
                <Icon name="check" size={10} />
              </span>
              Describe
            </button>
          </li>
          {WIZARD_STEPS.map((s, i) => (
            <li key={s.id}>
              <button type="button" aria-current={s.id === step ? 'step' : undefined} onClick={() => goTo(s.id)}>
                <span className="ag-wizard-num" aria-hidden>
                  {i + 1}
                </span>
                {s.label}
              </button>
            </li>
          ))}
        </ol>
      </nav>

      {step === 'framework' && <FrameworkStep spec={spec} onChange={setSpec} catalogue={catalogue} developer={developer} />}
      {step === 'team' && <TeamStep spec={spec} onChange={setSpec} catalog={capabilities.tools} developer={developer} />}
      {step === 'tools' && <ToolsStep spec={spec} onChange={setSpec} catalog={capabilities.tools} />}
      {step === 'safety' && <SafetyStep spec={spec} onChange={setSpec} catalog={capabilities.tools} onEditTools={() => goTo('tools')} />}
      {step === 'review' && (
        <ReviewStep
          spec={spec}
          plan={plan}
          catalog={capabilities.tools}
          framework={framework}
          developer={developer}
          onChange={setSpec}
          goTo={goTo}
          identity={identity}
          appliedDefaults={draft.appliedDefaults}
        />
      )}

      <div className="ag-wizard-footer">
        <Button variant="ghost" onClick={() => goTo(index > 0 ? WIZARD_STEPS[index - 1].id : 'describe')} disabled={create.busy}>
          <Icon name="arrow-l" size={13} /> {index > 0 ? WIZARD_STEPS[index - 1].label : 'Description'}
        </Button>
        {step === 'review' ? (
          <div className="ag-row" style={{ gap: 10, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <Button variant="ghost" onClick={() => goTo('framework')} disabled={create.busy}>
              Customize step by step
            </Button>
            <Button variant="primary" onClick={() => void create.run()} disabled={create.busy || !draft.name.trim()}>
              {create.busy ? 'Creating…' : 'Approve and create'}
            </Button>
          </div>
        ) : (
          <div className="ag-row" style={{ gap: 10, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <Button variant="quiet" onClick={() => goTo('review')}>
              Skip to review
            </Button>
            <Button variant="primary" onClick={() => goTo(WIZARD_STEPS[index + 1].id)}>
              Next: {WIZARD_STEPS[index + 1].label} <Icon name="arrow" size={13} />
            </Button>
          </div>
        )}
      </div>
      {step === 'review' && <InlineError error={create.error} />}
    </Page>
  );
}
