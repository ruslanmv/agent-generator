// Review and edit a draft specification before it is saved as a version.

import { useEffect, useState } from 'react';
import type { CatalogTool, Spec } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Checkbox, Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { Toggle } from '@/components/primitives/Toggle';
import { Notice } from '@/components/ui/feedback';
import { Field, Textarea } from '@/components/ui/forms';
import { Panel } from '@/components/ui/layout';
import {
  addTool,
  catalogEntry,
  hasTool,
  limitsOf,
  llmOf,
  needsApproval,
  patch,
  permissionsOf,
  removeTool,
  setApproval,
  setKnowledge,
} from '@/lib/spec-edit';
import { tokens } from '@/styles/tokens';

export function SpecEditor({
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
  return (
    <div className="ag-stack" style={{ gap: 20 }}>
      <Panel title="About this agent">
        <div className="ag-stack">
          <Field label="Description" htmlFor="spec-description">
            <Input
              id="spec-description"
              value={spec.description}
              maxLength={500}
              onChange={(e) => onChange(patch(spec, 'description', e.target.value))}
            />
          </Field>
          <Field
            label="Instructions"
            htmlFor="spec-instructions"
            hint="How the agent should behave: tone, rules, what to avoid. Given to the model on every run."
          >
            <Textarea
              id="spec-instructions"
              rows={4}
              value={spec.instructions ?? ''}
              onChange={(e) => onChange(patch(spec, 'instructions', e.target.value))}
            />
          </Field>
        </div>
      </Panel>

      <StepsEditor spec={spec} onChange={onChange} developer={developer} />
      <ToolsEditor spec={spec} onChange={onChange} catalog={catalog} />

      {developer && <LimitsEditor spec={spec} onChange={onChange} />}
      {developer && <SpecJson spec={spec} onChange={onChange} />}
    </div>
  );
}

function StepsEditor({ spec, onChange, developer }: { spec: Spec; onChange: (s: Spec) => void; developer: boolean }) {
  const agentById = new Map(spec.agents.map((a) => [a.id, a]));
  const updateTask = (index: number, field: 'description' | 'expected_output', value: string) => {
    const tasks = spec.tasks.map((t, i) => (i === index ? { ...t, [field]: value } : t));
    onChange(patch(spec, 'tasks', tasks));
  };
  const updateAgent = (id: string, field: 'role' | 'goal', value: string) => {
    onChange(patch(spec, 'agents', spec.agents.map((a) => (a.id === id ? { ...a, [field]: value } : a))));
  };
  return (
    <Panel title={spec.tasks.length === 1 ? 'What it does' : `What it does · ${spec.tasks.length} steps`}>
      <div className="ag-stack">
        {spec.tasks.map((task, index) => {
          const agent = agentById.get(task.agent_id);
          return (
            <div key={task.id} style={{ borderLeft: `2px solid ${tokens.accent}`, paddingLeft: 14 }} className="ag-stack">
              <div className="ag-row" style={{ gap: 10 }}>
                <span className="ag-eyebrow">Step {index + 1}</span>
                {agent && <Pill>{agent.role}</Pill>}
                {developer && (
                  <span className="ag-mono ag-small">
                    {task.id}
                    {task.depends_on?.length ? ` ← ${task.depends_on.join(', ')}` : ''}
                  </span>
                )}
              </div>
              <Field label="Task" htmlFor={`task-${task.id}`}>
                <Textarea
                  id={`task-${task.id}`}
                  rows={2}
                  value={task.description}
                  onChange={(e) => updateTask(index, 'description', e.target.value)}
                />
              </Field>
              <Field label="Expected result" htmlFor={`out-${task.id}`}>
                <Input id={`out-${task.id}`} value={task.expected_output} onChange={(e) => updateTask(index, 'expected_output', e.target.value)} />
              </Field>
              {developer && agent && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 12 }}>
                  <Field label="Role" htmlFor={`role-${agent.id}`}>
                    <Input id={`role-${agent.id}`} value={agent.role} onChange={(e) => updateAgent(agent.id, 'role', e.target.value)} />
                  </Field>
                  <Field label="Goal" htmlFor={`goal-${agent.id}`}>
                    <Input id={`goal-${agent.id}`} value={agent.goal} onChange={(e) => updateAgent(agent.id, 'goal', e.target.value)} />
                  </Field>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

export function ToolsEditor({ spec, onChange, catalog }: { spec: Spec; onChange: (s: Spec) => void; catalog: CatalogTool[] }) {
  const knowledgeOn = Boolean(spec.knowledge?.enabled);
  const permissions = permissionsOf(spec);
  return (
    <Panel title="Tools and permissions">
      <div className="ag-stack">
        <label className="ag-row" style={{ gap: 12, alignItems: 'flex-start', cursor: 'pointer' }}>
          <Toggle checked={knowledgeOn} onChange={(on) => onChange(setKnowledge(spec, on, catalog))} label="Answer from my documents" />
          <span>
            <span style={{ fontSize: 14, fontWeight: 500 }}>Answer from my documents</span>
            <span className="ag-small" style={{ display: 'block' }}>
              Upload PDF, TXT, Markdown or CSV files after creating the agent. Answers cite the passages used. Documents stay private to this agent.
            </span>
          </span>
        </label>

        <div>
          <div className="ag-cap" style={{ marginBottom: 8 }}>Tools the agent may use</div>
          <div style={{ border: `1px solid ${tokens.border}` }}>
            {catalog.map((tool) => {
              const on = hasTool(spec, tool.name);
              const entry = (spec.tools ?? []).find((t) => t.template === tool.name);
              return (
                <div key={tool.name} style={{ display: 'flex', gap: 12, padding: '12px 14px', borderBottom: `1px solid ${tokens.border}`, alignItems: 'flex-start' }}>
                  <Checkbox
                    checked={on}
                    label={`Use ${tool.title}`}
                    onChange={(next) => onChange(next ? addTool(spec, tool, catalog) : removeTool(spec, tool.name, catalog))}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                      <span style={{ fontSize: 14, fontWeight: 500 }}>{tool.title}</span>
                      {tool.network && <Pill>internet</Pill>}
                      {tool.writes && <Pill variant="warn">acts outside</Pill>}
                      {tool.needs_knowledge && <Pill>documents</Pill>}
                      {tool.credentials.length > 0 && <Pill>needs {tool.credentials.join(', ')}</Pill>}
                    </div>
                    <div className="ag-small" style={{ marginTop: 3 }}>{tool.description}</div>
                    {on && entry && (
                      <ApprovalRow
                        locked={tool.requires_approval}
                        checked={needsApproval(spec, entry, catalogEntry(catalog, entry))}
                        onChange={(required) => onChange(setApproval(spec, entry.id, required))}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <Notice tone={permissions.network || permissions.external_write ? 'warn' : 'info'} title="What this agent is allowed to do">
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            <li>{permissions.network ? 'Reach public websites (private and local addresses stay blocked).' : 'No internet access.'}</li>
            <li>
              {permissions.external_write
                ? 'Send information to an outside system — only after you approve each action.'
                : 'No actions outside this app.'}
            </li>
            <li>{knowledgeOn ? 'Read the documents you upload to this agent.' : 'No access to documents.'}</li>
          </ul>
        </Notice>
      </div>
    </Panel>
  );
}

function ApprovalRow({ locked, checked, onChange }: { locked: boolean; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="ag-row" style={{ marginTop: 8, gap: 8, fontSize: 12, color: tokens.ink3, cursor: locked ? 'default' : 'pointer' }}>
      <Checkbox checked={checked || locked} disabled={locked} onChange={onChange} />
      {locked ? (
        <span>
          <Icon name="lock" size={11} /> Always asks for your approval before acting
        </span>
      ) : (
        <span>Ask for my approval before each use</span>
      )}
    </label>
  );
}

function LimitsEditor({ spec, onChange }: { spec: Spec; onChange: (s: Spec) => void }) {
  const limits = limitsOf(spec);
  const llm = llmOf(spec);
  const num = (value: string, fallback: number) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
  };
  return (
    <Panel title="Limits">
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 12 }}>
        <Field label="Model turns per step" hint="1–50">
          <Input type="number" min={1} max={50} value={limits.max_steps} onChange={(e) => onChange(patch(spec, 'limits', { ...limits, max_steps: num(e.target.value, 8) }))} />
        </Field>
        <Field label="Tool calls per run" hint="0–200">
          <Input type="number" min={0} max={200} value={limits.max_tool_calls} onChange={(e) => onChange(patch(spec, 'limits', { ...limits, max_tool_calls: Math.max(0, Number(e.target.value) || 0) }))} />
        </Field>
        <Field label="Time limit (seconds)" hint="5–3600">
          <Input type="number" min={5} max={3600} value={limits.timeout_seconds} onChange={(e) => onChange(patch(spec, 'limits', { ...limits, timeout_seconds: num(e.target.value, 300) }))} />
        </Field>
        <Field label="Temperature" hint="0 = most predictable">
          <Input type="number" min={0} max={2} step={0.1} value={llm.temperature} onChange={(e) => onChange(patch(spec, 'llm', { ...llm, temperature: Number(e.target.value) }))} />
        </Field>
        <Field label="Max tokens per reply">
          <Input type="number" min={16} value={llm.max_tokens} onChange={(e) => onChange(patch(spec, 'llm', { ...llm, max_tokens: num(e.target.value, 1024) }))} />
        </Field>
      </div>
    </Panel>
  );
}

/** The full specification as JSON. Edits apply only when they parse. */
export function SpecJson({ spec, onChange, readOnly = false }: { spec: Spec; onChange?: (s: Spec) => void; readOnly?: boolean }) {
  const pretty = JSON.stringify(spec, null, 2);
  const [text, setText] = useState(pretty);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    // Follow outside changes, but keep the user's own formatting while they type.
    setText((current) => {
      try {
        if (JSON.stringify(JSON.parse(current)) === JSON.stringify(JSON.parse(pretty))) return current;
      } catch {
        /* the text being typed is not valid JSON yet */
      }
      return pretty;
    });
  }, [pretty]);
  return (
    <Panel title="Specification (JSON)">
      <Textarea
        aria-label="Specification JSON"
        className="ag-mono"
        readOnly={readOnly}
        spellCheck={false}
        rows={18}
        value={text}
        style={{ fontFamily: tokens.mono, fontSize: 12 }}
        onChange={(e) => {
          setText(e.target.value);
          try {
            const parsed = JSON.parse(e.target.value) as Spec;
            setProblem(null);
            onChange?.(parsed);
          } catch (err) {
            setProblem((err as Error).message);
          }
        }}
      />
      {problem && <div style={{ color: tokens.err, fontSize: 12, marginTop: 6 }}>Not valid JSON yet: {problem}</div>}
    </Panel>
  );
}
