// Node library: add steps, agents and tools from this server's reviewed tool catalogue.
// Only catalogue tools can be added; permissions follow from the catalogue entry.

import { useMemo, useState } from 'react';
import type { CatalogTool, Spec } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';

export interface LibraryProps {
  spec: Spec;
  catalog: CatalogTool[];
  /** Agents a new tool is given to (from the selection). */
  toolTargets: { id: string; label: string }[];
  /** Where a new step goes (from the selection). */
  stepHint: string;
  collapsed: boolean;
  onToggle: () => void;
  onAddTask: () => void;
  onAddAgent: () => void;
  onAddTool: (tool: CatalogTool) => void;
  /** Rendered as a sheet on narrow screens. */
  sheet?: boolean;
  onClose?: () => void;
}

export function ToolFlags({ tool, asks }: { tool: CatalogTool; asks?: boolean }) {
  return (
    <span className="ag-row" style={{ flexWrap: 'wrap', gap: 4 }}>
      {tool.network && <Pill title="Reaches public websites">internet</Pill>}
      {tool.writes && <Pill variant="warn" title="Changes something outside this app">acts outside</Pill>}
      {(tool.requires_approval || asks) && (
        <Pill variant="accent" title={tool.requires_approval ? 'Always waits for your approval' : 'Waits for your approval'}>
          <Icon name="lock" size={10} /> asks first
        </Pill>
      )}
      {tool.needs_knowledge && <Pill title="Reads the documents you upload">documents</Pill>}
      {tool.credentials.length > 0 && <Pill title="Needs a secret set in the project">needs {tool.credentials.join(', ')}</Pill>}
    </span>
  );
}

export function Library(props: LibraryProps) {
  const { spec, catalog, toolTargets, collapsed, onToggle } = props;
  const [query, setQuery] = useState('');
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const tool of spec.tools ?? []) map.set(tool.template, (map.get(tool.template) ?? 0) + 1);
    return map;
  }, [spec.tools]);
  const q = query.trim().toLowerCase();
  const tools = catalog.filter((t) => !q || `${t.title} ${t.name} ${t.description}`.toLowerCase().includes(q));

  if (collapsed && !props.sheet) {
    return (
      <aside className="pl-library is-collapsed" aria-label="Add nodes">
        <button type="button" className="ag-iconbtn" onClick={onToggle} aria-label="Show the node library" title="Show the node library" aria-expanded="false">
          <Icon name="sidebar" size={15} />
        </button>
        <button type="button" className="ag-iconbtn" onClick={props.onAddTask} aria-label="Add a step" title="Add a step">
          <Icon name="flow" size={15} />
        </button>
        <button type="button" className="ag-iconbtn" onClick={props.onAddAgent} aria-label="Add an agent" title="Add an agent">
          <Icon name="agent" size={15} />
        </button>
        <button type="button" className="ag-iconbtn" onClick={onToggle} aria-label="Add a tool" title="Add a tool">
          <Icon name="tool" size={15} />
        </button>
      </aside>
    );
  }

  return (
    <aside className={`pl-library${props.sheet ? ' pl-sheet' : ''}`} aria-label="Add nodes">
      <div className="pl-panel-head">
        <span className="ag-h4 ag-grow">Add</span>
        {props.sheet ? (
          <button type="button" className="ag-iconbtn" onClick={props.onClose} aria-label="Close the library">
            <Icon name="x" size={14} />
          </button>
        ) : (
          <button type="button" className="ag-iconbtn" onClick={onToggle} aria-label="Hide the node library" title="Hide the node library" aria-expanded="true">
            <Icon name="sidebar" size={15} />
          </button>
        )}
      </div>
      <div className="pl-panel-body ag-stack" style={{ gap: 14 }}>
        <div className="ag-stack" style={{ gap: 6 }}>
          <button type="button" className="pl-lib-item" onClick={props.onAddTask}>
            <Icon name="flow" size={15} />
            <span className="ag-grow">
              <span className="pl-lib-title">Step</span>
              <span className="ag-small pl-lib-desc">{props.stepHint}</span>
            </span>
            <Icon name="plus" size={14} />
          </button>
          <button type="button" className="pl-lib-item" onClick={props.onAddAgent}>
            <Icon name="agent" size={15} />
            <span className="ag-grow">
              <span className="pl-lib-title">Agent</span>
              <span className="ag-small pl-lib-desc">A role that performs steps</span>
            </span>
            <Icon name="plus" size={14} />
          </button>
        </div>

        <div className="ag-stack" style={{ gap: 8 }}>
          <div className="ag-cap">Tools</div>
          <Input placeholder="Search tools…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search tools" />
          <div className="ag-small" aria-live="polite">
            {toolTargets.length > 0
              ? `New tools go to ${toolTargets.map((t) => t.label).join(', ')}.`
              : 'Select an agent or step first, or the tool is added unassigned.'}
          </div>
          {catalog.length === 0 && <div className="ag-small">This server offers no tools.</div>}
          {catalog.length > 0 && tools.length === 0 && <div className="ag-small">No tool matches “{query}”.</div>}
          <ul className="pl-lib-tools">
            {tools.map((tool) => {
              const used = counts.get(tool.name) ?? 0;
              return (
                <li key={tool.name} className="pl-lib-tool">
                  <div className="ag-row" style={{ alignItems: 'flex-start', gap: 8 }}>
                    <div className="ag-grow">
                      <div className="pl-lib-title">
                        {tool.title} {used > 0 && <span className="ag-small">· in use{used > 1 ? ` ×${used}` : ''}</span>}
                      </div>
                      <div className="ag-small pl-lib-desc">{tool.description}</div>
                    </div>
                    <button
                      type="button"
                      className="ag-btn ag-btn-ghost ag-btn-sm"
                      onClick={() => props.onAddTool(tool)}
                      aria-label={`Add ${tool.title}${toolTargets.length ? ` to ${toolTargets.map((t) => t.label).join(', ')}` : ''}`}
                    >
                      <Icon name="plus" size={12} /> {used > 0 ? 'Another' : 'Add'}
                    </button>
                  </div>
                  <ToolFlags tool={tool} />
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </aside>
  );
}
