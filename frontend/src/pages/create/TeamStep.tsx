// Step 2: what the agent is for, the agents (roles, goals, background, tools) and the steps
// (task, expected result, who handles it, what it waits for).

import type { ReactNode } from 'react';
import type { CatalogTool, Spec } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Checkbox, Input } from '@/components/primitives/Input';
import { Notice } from '@/components/ui/feedback';
import { Field, Select, Textarea } from '@/components/ui/forms';
import { Panel } from '@/components/ui/layout';
import { patch } from '@/lib/spec-edit';
import {
  addAgent,
  addTask,
  canMoveTask,
  moveTask,
  removeAgent,
  removeTask,
  setAgentTool,
  setDependency,
  structureProblems,
  tasksOfAgent,
  updateAgent,
  updateTask,
} from '@/lib/spec-structure';

/** A checkbox with a visible label; clicking the text toggles it. */
function CheckRow({ checked, onChange, children }: { checked: boolean; onChange: (on: boolean) => void; children: ReactNode }) {
  return (
    <label>
      <Checkbox checked={checked} onChange={onChange} />
      <span>{children}</span>
    </label>
  );
}

const short = (text: string, n = 48) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

export function TeamStep({
  spec,
  onChange,
  catalog,
  developer,
}: {
  spec: Spec;
  onChange: (spec: Spec) => void;
  catalog: CatalogTool[];
  developer: boolean;
}) {
  const problems = structureProblems(spec);
  return (
    <div className="ag-stack" style={{ gap: 20 }}>
      <Panel title="About this agent">
        <div className="ag-stack">
          <Field label="Description" htmlFor="spec-description">
            <Input id="spec-description" value={spec.description} maxLength={500} onChange={(e) => onChange(patch(spec, 'description', e.target.value))} />
          </Field>
          <Field label="Instructions" htmlFor="spec-instructions" hint="Tone, rules and what to avoid. Every agent follows these on every run.">
            <Textarea id="spec-instructions" rows={4} maxLength={8000} value={spec.instructions ?? ''} onChange={(e) => onChange(patch(spec, 'instructions', e.target.value))} />
          </Field>
        </div>
      </Panel>

      <Agents spec={spec} onChange={onChange} catalog={catalog} developer={developer} />
      <Steps spec={spec} onChange={onChange} developer={developer} />

      {problems.length > 0 && (
        <Notice tone="warn" title="Still to fill in">
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Notice>
      )}
    </div>
  );
}

function Agents({ spec, onChange, catalog, developer }: { spec: Spec; onChange: (s: Spec) => void; catalog: CatalogTool[]; developer: boolean }) {
  const tools = spec.tools ?? [];
  const title = (template: string) => catalog.find((c) => c.name === template)?.title ?? template;
  return (
    <Panel
      title={spec.agents.length === 1 ? 'Agent' : `Agents · ${spec.agents.length}`}
      actions={
        <Button size="sm" variant="ghost" onClick={() => onChange(addAgent(spec))}>
          <Icon name="plus" size={13} /> Add agent
        </Button>
      }
    >
      <div className="ag-stack">
        {spec.agents.map((agent) => {
          const used = tasksOfAgent(spec, agent.id).length;
          const canRemove = spec.agents.length > 1 && used === 0;
          return (
            <div key={agent.id} className="ag-wizard-item">
              <div className="ag-row" style={{ justifyContent: 'space-between', gap: 8 }}>
                <span className="ag-row" style={{ gap: 8 }}>
                  <span className="ag-h4">{agent.role || 'Untitled agent'}</span>
                  {developer && <span className="ag-mono ag-small">{agent.id}</span>}
                </span>
                <Button
                  size="sm"
                  variant="quiet"
                  disabled={!canRemove}
                  title={canRemove ? undefined : used ? `Handles ${used} step(s); reassign them first.` : 'A project needs at least one agent.'}
                  onClick={() => onChange(removeAgent(spec, agent.id))}
                >
                  <Icon name="trash" size={13} /> Remove
                </Button>
              </div>
              <div className="ag-wizard-two">
                <Field label="Role" htmlFor={`agent-role-${agent.id}`}>
                  <Input id={`agent-role-${agent.id}`} value={agent.role} maxLength={120} onChange={(e) => onChange(updateAgent(spec, agent.id, { role: e.target.value }))} />
                </Field>
                <Field label="Goal" htmlFor={`agent-goal-${agent.id}`}>
                  <Input id={`agent-goal-${agent.id}`} value={agent.goal} maxLength={500} onChange={(e) => onChange(updateAgent(spec, agent.id, { goal: e.target.value }))} />
                </Field>
              </div>
              <Field label="Background" htmlFor={`agent-bg-${agent.id}`} hint="Optional context that shapes how this agent works.">
                <Textarea id={`agent-bg-${agent.id}`} rows={2} value={agent.backstory ?? ''} onChange={(e) => onChange(updateAgent(spec, agent.id, { backstory: e.target.value }))} />
              </Field>
              {tools.length > 0 && (
                <div>
                  <div className="ag-cap" style={{ marginBottom: 8 }}>Tools this agent may use</div>
                  <div className="ag-wizard-checks">
                    {tools.map((tool) => (
                      <CheckRow
                        key={tool.id}
                        checked={(agent.tools ?? []).includes(tool.id)}
                        onChange={(on) => onChange(setAgentTool(spec, agent.id, tool.id, on))}
                      >
                        {title(tool.template)}
                        {developer && <span className="ag-mono ag-small"> {tool.id}</span>}
                      </CheckRow>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

function Steps({ spec, onChange, developer }: { spec: Spec; onChange: (s: Spec) => void; developer: boolean }) {
  return (
    <Panel
      title={spec.tasks.length === 1 ? 'Step' : `Steps · ${spec.tasks.length}`}
      actions={
        <Button size="sm" variant="ghost" onClick={() => onChange(addTask(spec, spec.agents[0].id))}>
          <Icon name="plus" size={13} /> Add step
        </Button>
      }
    >
      <ol className="ag-stack" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {spec.tasks.map((task, index) => {
          const earlier = spec.tasks.slice(0, index);
          const label = `Step ${index + 1}`;
          return (
            <li key={task.id} className="ag-wizard-item" aria-label={label}>
              <div className="ag-row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <span className="ag-row" style={{ gap: 8 }}>
                  <span className="ag-eyebrow">{label}</span>
                  {developer && <span className="ag-mono ag-small">{task.id}</span>}
                </span>
                <span className="ag-row" style={{ gap: 4 }}>
                  <Button size="sm" variant="quiet" iconOnly aria-label={`Move ${label} up`} disabled={!canMoveTask(spec, task.id, -1)} onClick={() => onChange(moveTask(spec, task.id, -1))}>
                    <Icon name="chev-d" size={13} style={{ transform: 'rotate(180deg)' }} />
                  </Button>
                  <Button size="sm" variant="quiet" iconOnly aria-label={`Move ${label} down`} disabled={!canMoveTask(spec, task.id, 1)} onClick={() => onChange(moveTask(spec, task.id, 1))}>
                    <Icon name="chev-d" size={13} />
                  </Button>
                  <Button size="sm" variant="quiet" iconOnly aria-label={`Remove ${label}`} disabled={spec.tasks.length <= 1} onClick={() => onChange(removeTask(spec, task.id))}>
                    <Icon name="trash" size={13} />
                  </Button>
                </span>
              </div>
              <Field label="Task" htmlFor={`task-${task.id}`}>
                <Textarea id={`task-${task.id}`} rows={2} value={task.description} onChange={(e) => onChange(updateTask(spec, task.id, { description: e.target.value }))} />
              </Field>
              <div className="ag-wizard-two">
                <Field label="Handled by" htmlFor={`task-agent-${task.id}`}>
                  <Select id={`task-agent-${task.id}`} value={task.agent_id} onChange={(e) => onChange(updateTask(spec, task.id, { agent_id: e.target.value }))}>
                    {spec.agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.role || a.id}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Expected result" htmlFor={`task-out-${task.id}`}>
                  <Input id={`task-out-${task.id}`} value={task.expected_output} onChange={(e) => onChange(updateTask(spec, task.id, { expected_output: e.target.value }))} />
                </Field>
              </div>
              {earlier.length > 0 && (
                <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
                  <legend className="ag-cap" style={{ marginBottom: 8 }}>Starts after</legend>
                  <div className="ag-wizard-checks">
                    {earlier.map((dep, depIndex) => (
                      <CheckRow
                        key={dep.id}
                        checked={(task.depends_on ?? []).includes(dep.id)}
                        onChange={(on) => onChange(setDependency(spec, task.id, dep.id, on))}
                      >
                        {`Step ${depIndex + 1}${dep.description ? `: ${short(dep.description)}` : ''}`}
                      </CheckRow>
                    ))}
                  </div>
                  {(task.depends_on ?? []).length === 0 && (
                    <div className="ag-small" style={{ marginTop: 6 }}>Starts immediately, alongside other steps that wait for nothing.</div>
                  )}
                </fieldset>
              )}
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}
