// Editors for each kind of node. The inspector shows one; the list view shows all of them.
// Every field writes to the draft through the editor context (one undo step per field edit).

import { useEffect, useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Checkbox, Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { Toggle } from '@/components/primitives/Toggle';
import { Notice } from '@/components/ui/feedback';
import { Field, Select, Textarea } from '@/components/ui/forms';
import { projectPath } from '@/lib/navigation';
import {
  dropReference,
  edgeRemovalProblem,
  disconnect,
  reassignTasks,
  removeNodeProblem,
  setAgentTool,
  setDependencies,
  setInstructions,
  setKnowledgeEnabled,
  setKnowledgeTopK,
  setToolApproval,
  setToolInputs,
  updateAgent,
  updateLimits,
  updateLlm,
  updateMemory,
  updateTask,
  wouldCycle,
} from '@/lib/graph/edit';
import { idProblem } from '@/lib/graph/ids';
import { nodeKey, parseNodeKey, type GraphEdge } from '@/lib/graph/types';
import type { Issue } from '@/lib/graph/validate';
import { knowledgeOf, limitsOf, llmOf, needsApproval, patch, permissionsOf } from '@/lib/spec-edit';
import { tokens } from '@/styles/tokens';
import { usePipeline } from './context';
import { ToolFlags } from './Library';
import { catalogFor, edgeSentence, nodeName } from './labels';

// ── small inputs ──────────────────────────────────────────────────────

function TextField({
  label,
  value,
  onChange,
  rows,
  hint,
  maxLength,
  placeholder,
}: {
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  hint?: ReactNode;
  maxLength?: number;
  placeholder?: string;
}) {
  const { seal } = usePipeline();
  const id = useId();
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      {rows ? (
        <Textarea id={id} rows={rows} value={value} maxLength={maxLength} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onBlur={seal} />
      ) : (
        <Input id={id} value={value} maxLength={maxLength} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onBlur={seal} />
      )}
    </Field>
  );
}

function NumberField({
  label,
  value,
  min,
  max,
  step = 1,
  integer = true,
  hint,
  onChange,
}: {
  label: ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  integer?: boolean;
  hint?: ReactNode;
  onChange: (value: number) => void;
}) {
  const { seal } = usePipeline();
  const id = useId();
  const [text, setText] = useState(String(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(String(value));
  }, [value, focused]);
  const parsed = Number(text);
  const invalid = text.trim() === '' || !Number.isFinite(parsed) || parsed < min || parsed > max || (integer && !Number.isInteger(parsed));
  return (
    <Field label={label} htmlFor={id} hint={hint ?? `${min}–${max}`} error={invalid && text.trim() !== '' ? `Use ${integer ? 'a whole number' : 'a number'} from ${min} to ${max}.` : undefined}>
      <Input
        id={id}
        type="number"
        inputMode={integer ? 'numeric' : 'decimal'}
        min={min}
        max={max}
        step={step}
        value={text}
        aria-invalid={invalid}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          seal();
        }}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value.trim() !== '' && Number.isFinite(n)) onChange(n);
        }}
      />
    </Field>
  );
}

function IssueList({ issues }: { issues: Issue[] | undefined }) {
  if (!issues?.length) return null;
  return (
    <ul className="pl-issues-inline">
      {issues.map((issue, i) => (
        <li key={`${issue.code}${i}`} className={issue.level === 'error' ? 'is-err' : 'is-warn'}>
          <Icon name="warning" size={12} /> {issue.message}
        </li>
      ))}
    </ul>
  );
}

function RemoveButton({ nodeKeyValue, label }: { nodeKeyValue: string; label: string }) {
  const { spec, remove } = usePipeline();
  const problem = removeNodeProblem(spec, nodeKeyValue);
  return (
    <div className="ag-stack" style={{ gap: 4 }}>
      <div>
        <Button size="sm" variant="ghost" onClick={() => remove(nodeKeyValue)} disabled={Boolean(problem)} aria-describedby={problem ? `${nodeKeyValue}-why` : undefined}>
          <Icon name="trash" size={12} /> {label}
        </Button>
      </div>
      {problem && (
        <div className="ag-small" id={`${nodeKeyValue}-why`}>
          {problem}
        </div>
      )}
    </div>
  );
}

/** Developer mode: rename an id and every reference to it. */
function IdField({ kind, id }: { kind: 'task' | 'agent' | 'tool'; id: string }) {
  const { spec, rename } = usePipeline();
  const inputId = useId();
  const [value, setValue] = useState(id);
  useEffect(() => setValue(id), [id]);
  const pool = kind === 'task' ? spec.tasks : kind === 'agent' ? spec.agents : spec.tools ?? [];
  const problem = value === id ? null : idProblem(value, pool.map((x) => x.id).filter((x) => x !== id));
  return (
    <Field label="Id" htmlFor={inputId} hint="Renaming updates every reference to it." error={problem ?? undefined}>
      <div className="ag-row">
        <Input id={inputId} className="ag-mono ag-grow" value={value} onChange={(e) => setValue(e.target.value.trim())} aria-invalid={Boolean(problem)} />
        <Button size="sm" variant="ghost" disabled={value === id || Boolean(problem)} onClick={() => rename(kind, id, value)}>
          Rename
        </Button>
      </div>
    </Field>
  );
}

// ── steps ─────────────────────────────────────────────────────────────

export function DependencyPicker({ taskId }: { taskId: string }) {
  const { spec, attempt, developer } = usePipeline();
  const groupId = useId();
  const task = spec.tasks.find((t) => t.id === taskId);
  if (!task) return null;
  const others = spec.tasks.filter((t) => t.id !== taskId);
  const deps = task.depends_on ?? [];
  return (
    <div role="group" aria-labelledby={groupId} className="ag-stack" style={{ gap: 6 }}>
      <div id={groupId} style={{ fontSize: 13, fontWeight: 500, color: tokens.ink2 }}>
        Waits for {developer && <span className="ag-mono ag-small">depends_on</span>}
      </div>
      {others.length === 0 && <div className="ag-small">There is no other step yet.</div>}
      {others.map((other) => {
        const on = deps.includes(other.id);
        const loop = !on && wouldCycle(spec, taskId, other.id);
        const label = `Step ${spec.tasks.indexOf(other) + 1}: ${other.description || other.id}`;
        return (
          <label key={other.id} className="ag-row pl-check-row" style={{ cursor: loop ? 'not-allowed' : 'pointer' }} title={loop ? `${other.id} already waits for this step` : undefined}>
            <Checkbox
              checked={on}
              disabled={loop}
              label={label}
              onChange={(next) =>
                attempt(setDependencies(spec, taskId, next ? [...deps, other.id] : deps.filter((d) => d !== other.id)))
              }
            />
            <span className="ag-grow ag-truncate" style={{ fontSize: 13 }}>
              {label}
            </span>
            {loop && <span className="ag-small">would loop</span>}
            {developer && <span className="ag-mono ag-small">{other.id}</span>}
          </label>
        );
      })}
      {deps.filter((d) => !spec.tasks.some((t) => t.id === d)).map((d) => (
        <div key={d} className="ag-small" style={{ color: tokens.err }}>
          Waits for missing step '{d}'.
        </div>
      ))}
    </div>
  );
}

export function TaskFields({ taskId, showRemove = true }: { taskId: string; showRemove?: boolean }) {
  const { spec, apply, issues, developer, select } = usePipeline();
  const task = spec.tasks.find((t) => t.id === taskId);
  const agentSelect = useId();
  if (!task) return null;
  const agentKnown = spec.agents.some((a) => a.id === task.agent_id);
  return (
    <div className="ag-stack">
      <IssueList issues={issues.get(nodeKey.task(taskId))} />
      {developer && <IdField kind="task" id={task.id} />}
      <TextField
        label="What this step does"
        rows={3}
        value={task.description}
        onChange={(v) => apply(updateTask(spec, taskId, { description: v }), `task:${taskId}:description`)}
      />
      <TextField
        label="What it produces"
        rows={2}
        value={task.expected_output}
        onChange={(v) => apply(updateTask(spec, taskId, { expected_output: v }), `task:${taskId}:expected_output`)}
      />
      <Field label={<>Performed by {developer && <span className="ag-mono ag-small">agent_id</span>}</>} htmlFor={agentSelect}>
        <div className="ag-row">
          <Select id={agentSelect} className="ag-grow" value={task.agent_id} onChange={(e) => apply(updateTask(spec, taskId, { agent_id: e.target.value }))}>
            {!agentKnown && <option value={task.agent_id}>Missing agent '{task.agent_id}'</option>}
            {spec.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.role || a.id}
                {developer ? ` (${a.id})` : ''}
              </option>
            ))}
          </Select>
          {agentKnown && (
            <Button size="sm" variant="quiet" onClick={() => select({ type: 'node', key: nodeKey.agent(task.agent_id) })} aria-label="Open this agent">
              <Icon name="arrow" size={12} />
            </Button>
          )}
        </div>
      </Field>
      <DependencyPicker taskId={taskId} />
      {showRemove && <RemoveButton nodeKeyValue={nodeKey.task(taskId)} label="Remove step" />}
    </div>
  );
}

// ── agents ────────────────────────────────────────────────────────────

export function AgentFields({ agentId, showRemove = true }: { agentId: string; showRemove?: boolean }) {
  const { spec, apply, catalog, issues, developer, select, runnable } = usePipeline();
  const groupId = useId();
  const agent = spec.agents.find((a) => a.id === agentId);
  if (!agent) return null;
  const tools = spec.tools ?? [];
  const steps = spec.tasks.filter((t) => t.agent_id === agentId);
  return (
    <div className="ag-stack">
      <IssueList issues={issues.get(nodeKey.agent(agentId))} />
      {developer && <IdField kind="agent" id={agent.id} />}
      <TextField label="Role" value={agent.role} onChange={(v) => apply(updateAgent(spec, agentId, { role: v }), `agent:${agentId}:role`)} />
      <TextField label="Goal" rows={2} value={agent.goal} onChange={(v) => apply(updateAgent(spec, agentId, { goal: v }), `agent:${agentId}:goal`)} />
      <TextField
        label="Background"
        rows={3}
        value={agent.backstory ?? ''}
        hint="Context that shapes how the agent works."
        onChange={(v) => apply(updateAgent(spec, agentId, { backstory: v }), `agent:${agentId}:backstory`)}
      />
      <div role="group" aria-labelledby={groupId} className="ag-stack" style={{ gap: 6 }}>
        <div id={groupId} style={{ fontSize: 13, fontWeight: 500, color: tokens.ink2 }}>
          Tools it may use {developer && <span className="ag-mono ag-small">tools</span>}
        </div>
        {tools.length === 0 && <div className="ag-small">No tools yet. Add one from the library.</div>}
        {tools.map((tool) => {
          const on = (agent.tools ?? []).includes(tool.id);
          const entry = catalogFor(spec, catalog, tool.id);
          const label = `${entry?.title ?? tool.template}${developer ? ` (${tool.id})` : ''}`;
          return (
            <label key={tool.id} className="ag-row pl-check-row" style={{ cursor: 'pointer' }}>
              <Checkbox checked={on} label={label} onChange={(next) => apply(setAgentTool(spec, agentId, tool.id, next))} />
              <span className="ag-grow ag-truncate" style={{ fontSize: 13 }}>
                {label}
              </span>
            </label>
          );
        })}
      </div>
      <div className="ag-stack" style={{ gap: 6 }}>
        <div style={{ fontSize: 13, fontWeight: 500, color: tokens.ink2 }}>Steps it performs</div>
        {steps.length === 0 && <div className="ag-small">None. Assign a step to this agent, or connect it to one on the canvas.</div>}
        {steps.map((t) => (
          <button key={t.id} type="button" className="pl-link-row" onClick={() => select({ type: 'node', key: nodeKey.task(t.id) })}>
            <Icon name="flow" size={12} /> Step {spec.tasks.indexOf(t) + 1}: {t.description || t.id}
          </button>
        ))}
      </div>
      {agent.llm_override && (
        <Notice tone="warn" title="Own model setting">
          This agent names its own model, <span className="ag-mono">{agent.llm_override}</span>.{' '}
          {runnable
            ? 'The runtime on this server uses the project model for every agent, so this setting has no effect here.'
            : 'Only some exported frameworks (CrewAI) use it.'}{' '}
          It is kept as it is; edit it in the specification JSON (Developer mode, Workflow tab).
        </Notice>
      )}
      {showRemove && <RemoveButton nodeKeyValue={nodeKey.agent(agentId)} label="Remove agent" />}
    </div>
  );
}

// ── tools ─────────────────────────────────────────────────────────────

function InputsEditor({ toolId, template }: { toolId: string; template: string }) {
  const { spec, apply, seal } = usePipeline();
  const tool = (spec.tools ?? []).find((t) => t.id === toolId);
  const inputs = tool?.inputs ?? {};
  const serialized = JSON.stringify(inputs);
  const [rows, setRows] = useState<[string, string][]>(() => Object.entries(inputs));
  useEffect(() => {
    setRows((current) => {
      const valid = Object.fromEntries(current.filter(([k]) => k.trim()));
      return JSON.stringify(valid) === serialized ? current : Object.entries(JSON.parse(serialized) as Record<string, string>);
    });
  }, [serialized]);
  const keys = rows.map(([k]) => k.trim());
  const duplicate = keys.find((k, i) => k && keys.indexOf(k) !== i);
  const update = (next: [string, string][]) => {
    setRows(next);
    const named = next.filter(([k]) => k.trim());
    const names = named.map(([k]) => k.trim());
    if (new Set(names).size !== names.length) return; // wait until the names are unique
    apply(setToolInputs(spec, toolId, Object.fromEntries(named.map(([k, v]) => [k.trim(), v]))), `tool:${toolId}:inputs`);
  };
  const legendId = useId();
  return (
    <div role="group" aria-labelledby={legendId} className="ag-stack" style={{ gap: 6 }}>
      <div id={legendId} style={{ fontSize: 13, fontWeight: 500, color: tokens.ink2 }}>
        Settings
      </div>
      <div className="ag-small">
        {template === 'send_webhook'
          ? 'url_env names the project secret that holds the destination URL (default WEBHOOK_URL). Never put the URL itself here.'
          : 'Optional template settings. Most tools need none. Never put secrets here: use the project’s secrets.'}
      </div>
      {rows.map(([k, v], i) => (
        <div key={i} className="ag-row">
          <Input className="ag-mono" style={{ flex: '1 1 40%', minWidth: 0 }} aria-label={`Setting ${i + 1} name`} value={k} placeholder="name" onBlur={seal} onChange={(e) => update(rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))} />
          <Input style={{ flex: '1 1 60%', minWidth: 0 }} aria-label={`Setting ${i + 1} value`} value={v} placeholder="value" onBlur={seal} onChange={(e) => update(rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} />
          <Button size="sm" variant="quiet" iconOnly aria-label={`Remove setting ${k || i + 1}`} onClick={() => update(rows.filter((_, j) => j !== i))}>
            <Icon name="x" size={12} />
          </Button>
        </div>
      ))}
      {duplicate && <div style={{ fontSize: 12, color: tokens.err }}>Two settings are named “{duplicate}”. Rename one.</div>}
      <div>
        <Button size="sm" variant="ghost" onClick={() => setRows([...rows, ['', '']])}>
          <Icon name="plus" size={12} /> Add setting
        </Button>
      </div>
    </div>
  );
}

export function ToolFields({ toolId, showRemove = true }: { toolId: string; showRemove?: boolean }) {
  const { spec, apply, catalog, issues, developer, projectId } = usePipeline();
  const groupId = useId();
  const tool = (spec.tools ?? []).find((t) => t.id === toolId);
  if (!tool) return null;
  const entry = catalog.find((c) => c.name === tool.template);
  const asks = needsApproval(spec, tool, entry);
  return (
    <div className="ag-stack">
      <IssueList issues={issues.get(nodeKey.tool(toolId))} />
      {developer && <IdField kind="tool" id={tool.id} />}
      <div className="ag-stack" style={{ gap: 6 }}>
        <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          <span style={{ fontWeight: 600 }}>{entry?.title ?? tool.template}</span>
          <Pill mono title="Catalogue template (cannot be changed)">
            {tool.template}
          </Pill>
        </div>
        {entry ? (
          <>
            <div className="ag-small">{entry.description}</div>
            <ToolFlags tool={entry} asks={asks} />
            {entry.restrictions && <div className="ag-small">{entry.restrictions}</div>}
            {entry.credentials.length > 0 && (
              <div className="ag-small">
                Needs the secret{entry.credentials.length > 1 ? 's' : ''} <span className="ag-mono">{entry.credentials.join(', ')}</span>, set in the
                project&rsquo;s <Link className="ag-link" to={projectPath(projectId, 'settings')}>settings</Link>.
              </div>
            )}
          </>
        ) : (
          <div className="ag-small" style={{ color: tokens.err }}>
            This server&rsquo;s tool catalogue has no “{tool.template}”.
          </div>
        )}
      </div>
      <label className="ag-row" style={{ gap: 10, alignItems: 'flex-start', cursor: entry?.requires_approval ? 'default' : 'pointer' }}>
        <Toggle
          checked={asks}
          disabled={Boolean(entry?.requires_approval)}
          label="Ask before running"
          onChange={(on) => apply(setToolApproval(spec, toolId, on))}
        />
        <span>
          <span style={{ fontSize: 13, fontWeight: 500 }}>Ask before running</span>
          <span className="ag-small" style={{ display: 'block' }}>
            {entry?.requires_approval ? (
              <>
                <Icon name="lock" size={11} /> Always on: the catalogue marks this tool as sensitive.
              </>
            ) : (
              'A run pauses until you approve each use.'
            )}
          </span>
        </span>
      </label>
      <div role="group" aria-labelledby={groupId} className="ag-stack" style={{ gap: 6 }}>
        <div id={groupId} style={{ fontSize: 13, fontWeight: 500, color: tokens.ink2 }}>
          Agents that may use it
        </div>
        {spec.agents.map((agent) => {
          const on = (agent.tools ?? []).includes(toolId);
          const label = `${agent.role || agent.id}${developer ? ` (${agent.id})` : ''}`;
          return (
            <label key={agent.id} className="ag-row pl-check-row" style={{ cursor: 'pointer' }}>
              <Checkbox checked={on} label={label} onChange={(next) => apply(setAgentTool(spec, agent.id, toolId, next))} />
              <span className="ag-grow ag-truncate" style={{ fontSize: 13 }}>
                {label}
              </span>
            </label>
          );
        })}
      </div>
      <InputsEditor toolId={toolId} template={tool.template} />
      {showRemove && <RemoveButton nodeKeyValue={nodeKey.tool(toolId)} label="Remove tool" />}
    </div>
  );
}

// ── model ─────────────────────────────────────────────────────────────

export function ModelFields() {
  const { spec, apply, issues, projectId, developer } = usePipeline();
  const llm = llmOf(spec);
  const overrides = spec.agents.filter((a) => a.llm_override).length;
  return (
    <div className="ag-stack">
      <IssueList issues={issues.get(nodeKey.model)} />
      <Notice tone="info">
        Every agent uses this model. The connection that serves it (provider account, OllaBridge device, API key) is chosen in the
        project&rsquo;s <Link className="ag-link" to={projectPath(projectId, 'settings')}>settings</Link>.
      </Notice>
      <TextField label={<>Model {developer && <span className="ag-mono ag-small">llm.model</span>}</>} value={llm.model} onChange={(v) => apply(updateLlm(spec, { model: v }), 'llm:model')} />
      <TextField
        label={<>Provider {developer && <span className="ag-mono ag-small">llm.provider</span>}</>}
        value={llm.provider}
        hint="Used by exported projects to find the model’s address."
        onChange={(v) => apply(updateLlm(spec, { provider: v }), 'llm:provider')}
      />
      <div className="pl-grid-2">
        <NumberField label="Temperature" value={llm.temperature} min={0} max={2} step={0.1} integer={false} hint="0 = most predictable" onChange={(n) => apply(updateLlm(spec, { temperature: n }), 'llm:temperature')} />
        <NumberField label="Max tokens per reply" value={llm.max_tokens} min={16} max={32768} onChange={(n) => apply(updateLlm(spec, { max_tokens: n }), 'llm:max_tokens')} />
      </div>
      {overrides > 0 && (
        <div className="ag-small">
          {overrides} {overrides === 1 ? 'agent names' : 'agents name'} its own model; see the agent for what that means here.
        </div>
      )}
    </div>
  );
}

// ── project ───────────────────────────────────────────────────────────

export function ProjectFields() {
  const { spec, apply, catalog, projectId, developer } = usePipeline();
  const limits = limitsOf(spec);
  const knowledge = knowledgeOf(spec);
  const memory = { conversation: true, max_turns: 20, ...spec.memory };
  const permissions = permissionsOf(spec);
  return (
    <div className="ag-stack">
      <TextField
        label="Description"
        value={spec.description}
        maxLength={500}
        onChange={(v) => apply(patch(spec, 'description', v), 'description')}
      />
      <TextField
        label="Instructions"
        rows={5}
        value={spec.instructions ?? ''}
        maxLength={8000}
        hint="How every agent should behave: tone, rules, what to avoid."
        onChange={(v) => apply(setInstructions(spec, v), 'instructions')}
      />
      <div className="ag-cap">Limits</div>
      <div className="pl-grid-2">
        <NumberField label="Model turns per step" value={limits.max_steps} min={1} max={50} onChange={(n) => apply(updateLimits(spec, { max_steps: n }), 'limits:max_steps')} />
        <NumberField label="Tool calls per run" value={limits.max_tool_calls} min={0} max={200} onChange={(n) => apply(updateLimits(spec, { max_tool_calls: n }), 'limits:max_tool_calls')} />
        <NumberField label="Time limit (seconds)" value={limits.timeout_seconds} min={5} max={3600} onChange={(n) => apply(updateLimits(spec, { timeout_seconds: n }), 'limits:timeout_seconds')} />
      </div>
      <div className="ag-cap">Memory</div>
      <label className="ag-row" style={{ gap: 10, cursor: 'pointer' }}>
        <Toggle checked={memory.conversation} label="Remember the conversation" onChange={(on) => apply(updateMemory(spec, { conversation: on }))} />
        <span style={{ fontSize: 13 }}>Remember earlier messages in a conversation</span>
      </label>
      {memory.conversation && (
        <NumberField label="Earlier messages kept" value={memory.max_turns} min={0} max={200} onChange={(n) => apply(updateMemory(spec, { max_turns: n }), 'memory:max_turns')} />
      )}
      <div className="ag-cap">Documents</div>
      <label className="ag-row" style={{ gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}>
        <Toggle checked={knowledge.enabled} label="Answer from my documents" onChange={(on) => apply(setKnowledgeEnabled(spec, on, catalog))} />
        <span>
          <span style={{ fontSize: 13 }}>Answer from my documents</span>
          <span className="ag-small" style={{ display: 'block' }}>
            Turning this on adds document search; turning it off removes the document tools. Upload files in the{' '}
            <Link className="ag-link" to={projectPath(projectId, 'knowledge')}>Knowledge</Link> tab.
          </span>
        </span>
      </label>
      {knowledge.enabled && (
        <NumberField label="Passages per search" value={knowledge.top_k} min={1} max={20} onChange={(n) => apply(setKnowledgeTopK(spec, n), 'knowledge:top_k')} />
      )}
      <Notice tone={permissions.network || permissions.external_write ? 'warn' : 'info'} title="Allowed by its tools">
        <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
          <li>{permissions.network ? 'Reach public websites.' : 'No internet access.'}</li>
          <li>{permissions.external_write ? 'Send information to outside systems (with approval).' : 'No actions outside this app.'}</li>
          <li>{knowledge.enabled ? 'Read the documents uploaded to this agent.' : 'No access to documents.'}</li>
        </ul>
        <div style={{ marginTop: 4 }}>
          Derived from the tools{developer ? ' (permissions.network / external_write)' : ''}; adding or removing tools changes it.
        </div>
      </Notice>
    </div>
  );
}

// ── connections and missing references ────────────────────────────────

export function EdgeDetails({ edge }: { edge: GraphEdge }) {
  const { spec, catalog, attempt, select } = usePipeline();
  const problem = edgeRemovalProblem(edge);
  return (
    <div className="ag-stack">
      <p className="ag-body" style={{ margin: 0 }}>
        {edgeSentence(spec, catalog, edge)}
      </p>
      <div className="ag-row" style={{ flexWrap: 'wrap' }}>
        <Button size="sm" variant="ghost" onClick={() => select({ type: 'node', key: edge.from })}>
          Open {nodeName(spec, catalog, edge.from)}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => select({ type: 'node', key: edge.to })}>
          Open {nodeName(spec, catalog, edge.to)}
        </Button>
      </div>
      {problem ? (
        <div className="ag-small">{problem}</div>
      ) : (
        <div>
          <Button size="sm" variant="ghost" onClick={() => attempt(disconnect(spec, edge), 'Connection removed') && select(null)}>
            <Icon name="trash" size={12} /> Remove connection
          </Button>
        </div>
      )}
    </div>
  );
}

export function MissingDetails({ nodeKeyValue }: { nodeKeyValue: string }) {
  const { spec, attempt, catalog } = usePipeline();
  const { kind, ref } = parseNodeKey(nodeKeyValue);
  const [target, setTarget] = useState(spec.agents[0]?.id ?? '');
  const selectId = useId();
  const users =
    kind === 'task'
      ? spec.tasks.filter((t) => (t.depends_on ?? []).includes(ref)).map((t) => nodeName(spec, catalog, nodeKey.task(t.id)))
      : kind === 'agent'
        ? spec.tasks.filter((t) => t.agent_id === ref).map((t) => nodeName(spec, catalog, nodeKey.task(t.id)))
        : spec.agents.filter((a) => (a.tools ?? []).includes(ref)).map((a) => a.role || a.id);
  return (
    <div className="ag-stack">
      <Notice tone="err" title={`'${ref || '(empty)'}' is not defined`}>
        Referenced by {users.join(', ') || 'nothing'}. Saving is blocked until the reference is fixed.
      </Notice>
      {kind === 'agent' ? (
        spec.agents.length > 0 && (
          <Field label="Assign these steps to" htmlFor={selectId}>
            <div className="ag-row">
              <Select id={selectId} className="ag-grow" value={target} onChange={(e) => setTarget(e.target.value)}>
                {spec.agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.role || a.id}
                  </option>
                ))}
              </Select>
              <Button size="sm" variant="primary" onClick={() => attempt(reassignTasks(spec, ref, target), 'Steps reassigned')}>
                Assign
              </Button>
            </div>
          </Field>
        )
      ) : (
        <div>
          <Button size="sm" variant="ghost" onClick={() => attempt(dropReference(spec, nodeKeyValue), 'Reference removed')}>
            <Icon name="trash" size={12} /> Remove the reference{users.length > 1 ? 's' : ''}
          </Button>
        </div>
      )}
    </div>
  );
}
