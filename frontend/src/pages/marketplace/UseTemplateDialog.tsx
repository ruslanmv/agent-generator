// Create an agent from a template: a built-in starter template, or one of the user's own
// templates. The user names the agent and chooses the model; the model picker starts from
// the account's default for new agents (Settings → Defaults) when there is one.

import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import type { StarterTemplate } from '@/api/marketplace';
import { personalTemplates, type PersonalTemplate } from '@/api/settings';
import { ModelPicker, type ModelChoice } from '@/components/ModelPicker';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { Dialog } from '@/components/ui/Dialog';
import { InlineError, Notice } from '@/components/ui/feedback';
import { Field } from '@/components/ui/forms';
import { useToast } from '@/components/ui/Toast';
import { initialModelChoice } from '@/lib/new-agent-defaults';
import { usePreferences } from '@/lib/preferences';
import { useProjects } from '@/lib/project-context';
import { setModel } from '@/lib/spec-edit';
import { useAction } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';

export type TemplateSource =
  | { kind: 'starter'; template: StarterTemplate }
  | { kind: 'personal'; template: PersonalTemplate };

export function UseTemplateDialog({ source, onClose }: { source: TemplateSource; onClose: () => void }) {
  const navigate = useNavigate();
  const projects = useProjects();
  const toast = useToast();
  const { preferences } = usePreferences();
  const template = source.template;
  const [name, setName] = useState(template.name);
  const [choice, setChoice] = useState<ModelChoice>(() => initialModelChoice(preferences?.new_agent));
  const onChoice = useCallback((c: ModelChoice) => setChoice(c), []);

  const create = useAction(async () => {
    let agentId: string;
    if (source.kind === 'starter') {
      const agent = await agents.create({
        template_id: source.template.id,
        name: name.trim() || null,
        connection_id: choice.connectionId || null,
        model: choice.model || null,
      });
      agentId = agent.id;
    } else {
      // The saved specification, exactly as stored, with the model chosen here.
      const detail = await personalTemplates.get(source.template.id);
      const agent = await agents.create({
        spec: setModel(detail.spec, choice.model),
        name: name.trim() || null,
        connection_id: choice.connectionId || null,
        planner: 'template',
        note: `From your template “${detail.name}”`.slice(0, 280),
      });
      agentId = agent.id;
    }
    toast('Agent created');
    void projects.reload();
    navigate(`/projects/${agentId}`);
  });

  return (
    <Dialog
      title={`Use “${template.name}”`}
      onClose={onClose}
      width={620}
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={onClose} disabled={create.busy}>Cancel</Button>
          <Button size="sm" variant="primary" onClick={() => void create.run()} disabled={create.busy || !name.trim() || !choice.model}>
            {create.busy ? 'Creating…' : 'Create agent'}
          </Button>
        </>
      }
    >
      <div className="ag-stack">
        <Field label="Name" htmlFor="tpl-name">
          <Input id="tpl-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </Field>
        <ModelPicker value={choice} onChange={onChoice} />
        {source.kind === 'starter' ? (
          <>
            {source.template.setup.length > 0 && (
              <div>
                <div className="ag-cap" style={{ marginBottom: 4 }}>After creating it</div>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: tokens.ink2, lineHeight: 1.6 }}>
                  {source.template.setup.map((s) => <li key={s}>{s}</li>)}
                </ul>
              </div>
            )}
            <div className="ag-small">Expected result: {source.template.expected_output}</div>
          </>
        ) : (
          <>
            <div className="ag-small">
              The new agent starts from the specification saved in this template ({source.template.agents} agent
              {source.template.agents === 1 ? '' : 's'}, {source.template.tasks} task{source.template.tasks === 1 ? '' : 's'}). Documents and secrets are not part of a template.
            </div>
            {!source.template.runnable && (
              <Notice tone="warn">This template uses {source.template.framework}: the agent can be exported, but only LangGraph agents run on this server.</Notice>
            )}
          </>
        )}
        <InlineError error={create.error} />
      </div>
    </Dialog>
  );
}
