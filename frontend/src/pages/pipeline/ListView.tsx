// The graph as an ordered, editable list: the keyboard and screen-reader alternative to the
// canvas. Same draft, same edits, same validation; every control is a native button, select,
// checkbox or disclosure.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { moveTask } from '@/lib/graph/edit';
import { nodeKey, type Selection } from '@/lib/graph/types';
import type { Issue } from '@/lib/graph/validate';
import { usePipeline } from './context';
import { AgentFields, MissingDetails, ModelFields, ProjectFields, TaskFields, ToolFields } from './Fields';
import { catalogFor, KIND_LABEL } from './labels';

function Badge({ issues }: { issues: Issue[] | undefined }) {
  if (!issues?.length) return null;
  const errors = issues.filter((i) => i.level === 'error').length;
  const warnings = issues.length - errors;
  return (
    <span className={`pl-list-badge ${errors ? 'is-err' : 'is-warn'}`}>
      {errors ? `${errors} ${errors === 1 ? 'error' : 'errors'}` : `${warnings} ${warnings === 1 ? 'warning' : 'warnings'}`}
    </span>
  );
}

export function ListView({ selection, onAddTask, onAddAgent, onShowLibrary }: { selection: Selection; onAddTask: () => void; onAddAgent: () => void; onShowLibrary: () => void }) {
  const { spec, catalog, graph, issues, apply, select, developer } = usePipeline();
  const [open, setOpen] = useState<Set<string>>(() => new Set(selection?.type === 'node' ? [selection.key] : []));
  const root = useRef<HTMLDivElement>(null);
  const selectedKey = selection?.type === 'node' ? selection.key : null;

  // Open and reveal what was selected elsewhere (validation panel, canvas, add buttons).
  useEffect(() => {
    if (!selectedKey) return;
    setOpen((current) => (current.has(selectedKey) ? current : new Set(current).add(selectedKey)));
    const el = root.current?.querySelector<HTMLElement>(`[data-list-key="${CSS.escape(selectedKey)}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [selectedKey]);

  const item = (key: string, summary: ReactNode, body: ReactNode) => (
    <details
      className="pl-list-item"
      data-list-key={key}
      data-selected={key === selectedKey ? 'true' : undefined}
      open={open.has(key)}
      onToggle={(e) => {
        const isOpen = (e.currentTarget as HTMLDetailsElement).open;
        setOpen((current) => {
          if (isOpen === current.has(key)) return current;
          const next = new Set(current);
          if (isOpen) next.add(key);
          else next.delete(key);
          return next;
        });
        if (isOpen && key !== selectedKey) select(key === 'project' ? null : { type: 'node', key });
      }}
    >
      <summary>{summary}</summary>
      <div className="pl-list-body">{body}</div>
    </details>
  );

  const missing = graph.nodes.filter((n) => n.missing);
  const tools = spec.tools ?? [];

  return (
    <div className="pl-list" ref={root}>
      <section aria-labelledby="pl-list-steps" className="pl-list-section">
        <div className="pl-list-head">
          <h2 id="pl-list-steps" className="ag-h4">Steps, in order</h2>
          <Button size="sm" variant="ghost" onClick={onAddTask}>
            <Icon name="plus" size={12} /> Add step
          </Button>
        </div>
        <ol className="pl-list-items">
          {spec.tasks.map((task, index) => {
            const key = nodeKey.task(task.id);
            const agent = spec.agents.find((a) => a.id === task.agent_id);
            const deps = (task.depends_on ?? []).map((d) => {
              const n = spec.tasks.findIndex((t) => t.id === d);
              return n >= 0 ? `step ${n + 1}` : `missing '${d}'`;
            });
            return (
              <li key={`${task.id}-${index}`}>
                {item(
                  key,
                  <span className="pl-list-summary">
                    <span className="pl-list-kind">Step {index + 1}</span>
                    <span className="pl-list-title">{task.description || 'No description'}</span>
                    <span className="ag-small">
                      by {agent ? agent.role || agent.id : `missing '${task.agent_id}'`} · {deps.length ? `waits for ${deps.join(', ')}` : 'starts from the input'}
                      {developer ? ` · ${task.id}` : ''}
                    </span>
                    <Badge issues={issues.get(key)} />
                  </span>,
                  <>
                    <div className="ag-row" style={{ flexWrap: 'wrap' }}>
                      <Button size="sm" variant="ghost" disabled={index === 0} onClick={() => apply(moveTask(spec, task.id, -1))} aria-label={`Move step ${index + 1} earlier`}>
                        Move earlier
                      </Button>
                      <Button size="sm" variant="ghost" disabled={index === spec.tasks.length - 1} onClick={() => apply(moveTask(spec, task.id, 1))} aria-label={`Move step ${index + 1} later`}>
                        Move later
                      </Button>
                      <span className="ag-small">Order sets how results of parallel final steps are joined.</span>
                    </div>
                    <TaskFields taskId={task.id} />
                  </>,
                )}
              </li>
            );
          })}
        </ol>
      </section>

      <section aria-labelledby="pl-list-agents" className="pl-list-section">
        <div className="pl-list-head">
          <h2 id="pl-list-agents" className="ag-h4">Agents</h2>
          <Button size="sm" variant="ghost" onClick={onAddAgent}>
            <Icon name="plus" size={12} /> Add agent
          </Button>
        </div>
        <ul className="pl-list-items">
          {spec.agents.map((agent, index) => {
            const key = nodeKey.agent(agent.id);
            const steps = spec.tasks.filter((t) => t.agent_id === agent.id).length;
            return (
              <li key={`${agent.id}-${index}`}>
                {item(
                  key,
                  <span className="pl-list-summary">
                    <span className="pl-list-kind">Agent</span>
                    <span className="pl-list-title">{agent.role || agent.id}</span>
                    <span className="ag-small">
                      {steps} {steps === 1 ? 'step' : 'steps'} · {(agent.tools ?? []).length} tools{developer ? ` · ${agent.id}` : ''}
                    </span>
                    <Badge issues={issues.get(key)} />
                  </span>,
                  <AgentFields agentId={agent.id} />,
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="pl-list-tools" className="pl-list-section">
        <div className="pl-list-head">
          <h2 id="pl-list-tools" className="ag-h4">Tools</h2>
          <Button size="sm" variant="ghost" onClick={onShowLibrary}>
            <Icon name="plus" size={12} /> Add tool
          </Button>
        </div>
        {tools.length === 0 && <p className="ag-small">No tools. Add one from the library.</p>}
        <ul className="pl-list-items">
          {tools.map((tool, index) => {
            const key = nodeKey.tool(tool.id);
            const users = spec.agents.filter((a) => (a.tools ?? []).includes(tool.id)).map((a) => a.role || a.id);
            return (
              <li key={`${tool.id}-${index}`}>
                {item(
                  key,
                  <span className="pl-list-summary">
                    <span className="pl-list-kind">Tool</span>
                    <span className="pl-list-title">{catalogFor(spec, catalog, tool.id)?.title ?? tool.template}</span>
                    <span className="ag-small">
                      {users.length ? `used by ${users.join(', ')}` : 'not used'}
                      {developer ? ` · ${tool.id}` : ''}
                    </span>
                    <Badge issues={issues.get(key)} />
                  </span>,
                  <ToolFields toolId={tool.id} />,
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {missing.length > 0 && (
        <section aria-labelledby="pl-list-missing" className="pl-list-section">
          <div className="pl-list-head">
            <h2 id="pl-list-missing" className="ag-h4">Missing references</h2>
          </div>
          <ul className="pl-list-items">
            {missing.map((node) => (
              <li key={node.key}>
                {item(
                  node.key,
                  <span className="pl-list-summary">
                    <span className="pl-list-kind">Missing {KIND_LABEL[node.kind].toLowerCase()}</span>
                    <span className="pl-list-title ag-mono">{node.ref || '(empty)'}</span>
                    <Badge issues={[{ level: 'error', code: 'missing', message: '' }]} />
                  </span>,
                  <MissingDetails nodeKeyValue={node.key} />,
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="pl-list-model" className="pl-list-section">
        <div className="pl-list-head">
          <h2 id="pl-list-model" className="ag-h4">Model and project</h2>
        </div>
        <ul className="pl-list-items">
          <li>{item(nodeKey.model, <span className="pl-list-summary"><span className="pl-list-kind">Model</span><span className="pl-list-title">{spec.llm?.model || 'No model named'}</span><Badge issues={issues.get(nodeKey.model)} /></span>, <ModelFields />)}</li>
          <li>{item('project', <span className="pl-list-summary"><span className="pl-list-kind">Project</span><span className="pl-list-title">Instructions, limits, memory, documents</span></span>, <ProjectFields />)}</li>
        </ul>
      </section>
    </div>
  );
}
