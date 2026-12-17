// Create: describe the job → review and edit the draft → create the agent.
//
// The draft is planned by the chosen model (or, if the user picks no model, by simple
// keyword rules — and the screen says so). Nothing is saved until "Create agent"; the
// specification shown is exactly the one stored as version 1.

import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import type { Plan, Spec } from '@/api/types';
import { ModelPicker, type ModelChoice } from '@/components/ModelPicker';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { SpecEditor } from '@/components/spec/SpecEditor';
import { InlineError, Notice } from '@/components/ui/feedback';
import { Field, Select, Textarea } from '@/components/ui/forms';
import { Page, Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { usePrefs } from '@/lib/prefs';
import { useCapabilities } from '@/lib/session';
import { displayName, setModel } from '@/lib/spec-edit';
import { useAction } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';

const DRAFT_KEY = 'ag.create.draft';

const EXAMPLES = [
  'Answer questions about our HR policies from the PDFs I upload, and say which document each answer comes from.',
  'Research a topic on the web and write a short briefing with numbered sources.',
  'Look at the sales CSV I upload and explain revenue by region and product.',
];

interface Draft {
  prompt: string;
  choice: ModelChoice;
  planner: 'auto' | 'model' | 'rules';
  plan: Plan | null;
  spec: Spec | null;
  name: string;
}

function loadDraft(): Draft {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    if (raw) return JSON.parse(raw) as Draft;
  } catch {
    /* ignore a corrupt draft */
  }
  return { prompt: '', choice: { connectionId: '', model: '' }, planner: 'auto', plan: null, spec: null, name: '' };
}

export function CreatePage() {
  const [draft, setDraft] = useState<Draft>(loadDraft);
  const update = useCallback((change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change })), []);

  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {
      /* storage full or unavailable */
    }
  }, [draft]);

  if (draft.plan && draft.spec) return <Review draft={draft} update={update} />;
  return <Describe draft={draft} update={update} />;
}

function Describe({ draft, update }: { draft: Draft; update: (d: Partial<Draft>) => void }) {
  const { developer } = usePrefs();
  const onChoice = useCallback((choice: ModelChoice) => update({ choice }), [update]);
  const plan = useAction(async () => {
    const usesModel = Boolean(draft.choice.connectionId && draft.choice.model);
    const result = await agents.plan({
      prompt: draft.prompt.trim(),
      planner: developer ? draft.planner : usesModel ? 'model' : 'rules',
      connection_id: draft.choice.connectionId || null,
      model: draft.choice.model || null,
    });
    let spec = result.spec;
    if (usesModel && spec.llm?.model !== draft.choice.model) spec = setModel(spec, draft.choice.model);
    update({ plan: result, spec, name: displayName(spec) });
  });
  const canSubmit = draft.prompt.trim().length >= 8 && !plan.busy && (!draft.choice.connectionId || Boolean(draft.choice.model));

  return (
    <Page width={820}>
      <div className="ag-eyebrow" style={{ marginBottom: 10 }}>Create an agent</div>
      <h1 className="ag-h1" style={{ margin: '0 0 12px' }}>What would you like to automate?</h1>
      <p className="ag-body" style={{ margin: '0 0 24px', color: tokens.ink3, maxWidth: 620 }}>
        Describe the job in a sentence or two. You&apos;ll review and edit everything before the agent is created.
      </p>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) void plan.run();
        }}
        className="ag-stack"
        style={{ gap: 20 }}
      >
        <div>
          <label htmlFor="prompt" className="ag-sr-only">Describe the job</label>
          <Textarea
            id="prompt"
            rows={5}
            maxLength={8000}
            placeholder="For example: answer customer questions from our help-center articles, and ask me before escalating anything."
            value={draft.prompt}
            onChange={(e) => update({ prompt: e.target.value })}
            style={{ fontSize: 16, padding: 16 }}
          />
          <div className="ag-row" style={{ flexWrap: 'wrap', marginTop: 10, gap: 6 }}>
            <span className="ag-small">Try:</span>
            {EXAMPLES.map((example) => (
              <button
                key={example}
                type="button"
                onClick={() => update({ prompt: example })}
                style={{
                  border: `1px solid ${tokens.border}`,
                  background: '#fff',
                  padding: '4px 10px',
                  fontSize: 12,
                  color: tokens.ink2,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                {example.length > 64 ? `${example.slice(0, 62)}…` : example}
              </button>
            ))}
          </div>
        </div>

        <Panel title="Model">
          <div className="ag-stack">
            <ModelPicker value={draft.choice} onChange={onChoice} allowNone preferOllaBridge />
            {!draft.choice.connectionId && (
              <div className="ag-small">
                Without a model, the draft is made from keywords in your description — no AI is used for it. You can still edit it, and choose a model to run the agent later.
              </div>
            )}
            {developer && (
              <Field label="Planner" hint="Auto uses the model when one is chosen. There is no silent fallback: if the model fails, you see the error.">
                <Select value={draft.planner} onChange={(e) => update({ planner: e.target.value as Draft['planner'] })}>
                  <option value="auto">Auto</option>
                  <option value="model">Model only</option>
                  <option value="rules">Keyword rules only</option>
                </Select>
              </Field>
            )}
          </div>
        </Panel>

        <InlineError error={plan.error} />
        <div className="ag-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <Link to="/templates" style={{ color: tokens.accent, fontSize: 14 }}>
            Or start from a template <Icon name="arrow" size={12} />
          </Link>
          <Button type="submit" variant="primary" disabled={!canSubmit}>
            {plan.busy ? 'Drafting…' : 'Draft my agent'} <Icon name="arrow" size={14} />
          </Button>
        </div>
      </form>
    </Page>
  );
}

function Review({ draft, update }: { draft: Draft; update: (d: Partial<Draft>) => void }) {
  const capabilities = useCapabilities();
  const { developer } = usePrefs();
  const navigate = useNavigate();
  const toast = useToast();
  const plan = draft.plan!;
  const spec = draft.spec!;
  const onChoice = useCallback(
    (choice: ModelChoice) => update({ choice, spec: choice.model ? setModel(spec, choice.model) : spec }),
    [update, spec],
  );

  const create = useAction(async () => {
    const agent = await agents.create({
      spec,
      name: draft.name.trim() || null,
      connection_id: draft.choice.connectionId || null,
      planner: plan.planner,
    });
    sessionStorage.removeItem(DRAFT_KEY);
    toast('Agent created');
    navigate(`/agents/${agent.id}`);
  });

  return (
    <Page width={900}>
      <button
        type="button"
        onClick={() => update({ plan: null, spec: null })}
        style={{ background: 'none', border: 'none', color: tokens.ink3, cursor: 'pointer', padding: 0, fontSize: 13, marginBottom: 14 }}
      >
        <Icon name="arrow-l" size={12} /> Back to the description
      </button>
      <h1 className="ag-h2" style={{ margin: '0 0 6px' }}>Review your agent</h1>
      <p className="ag-body" style={{ margin: '0 0 20px', color: tokens.ink3 }}>
        Check what it will do and what it may access. Nothing is saved until you create it.
      </p>

      <div className="ag-stack" style={{ gap: 20 }}>
        <Notice tone={plan.planner === 'model' ? 'info' : 'warn'} title={plan.planner === 'model' ? 'Designed by your model' : 'Drafted from keywords'}>
          {plan.detail}
          {developer && plan.usage && (
            <span className="ag-mono" style={{ display: 'block', fontSize: 11, marginTop: 4 }}>
              usage {JSON.stringify(plan.usage)}
            </span>
          )}
        </Notice>
        {plan.warnings.length > 0 && (
          <Notice tone="warn" title="Worth checking">
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{plan.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
          </Notice>
        )}
        {plan.errors.length > 0 && (
          <Notice tone="err" title="This draft cannot run yet">
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{plan.errors.map((w) => <li key={w}>{w}</li>)}</ul>
          </Notice>
        )}

        <Panel title="Name and model">
          <div className="ag-stack">
            <Field label="Name" htmlFor="agent-name">
              <Input id="agent-name" value={draft.name} maxLength={80} onChange={(e) => update({ name: e.target.value })} />
            </Field>
            <ModelPicker value={draft.choice} onChange={onChoice} allowNone noneLabel="Choose later" />
          </div>
        </Panel>

        <SpecEditor spec={spec} onChange={(next) => update({ spec: next })} catalog={capabilities.tools} developer={developer} />

        <InlineError error={create.error} />
        <div className="ag-row" style={{ justifyContent: 'flex-end', gap: 10, paddingBottom: 24 }}>
          <Button variant="ghost" onClick={() => update({ plan: null, spec: null })} disabled={create.busy}>
            Back
          </Button>
          <Button variant="primary" onClick={() => void create.run()} disabled={create.busy || !draft.name.trim()}>
            {create.busy ? 'Creating…' : 'Create agent'}
          </Button>
        </div>
      </div>
    </Page>
  );
}
