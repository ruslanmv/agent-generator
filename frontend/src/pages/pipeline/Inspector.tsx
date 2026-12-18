// The inspector: edit what is selected, or the project-wide settings when nothing is.
// On narrow screens it is a sheet over the canvas.

import { forwardRef } from 'react';
import { Icon } from '@/components/icons/Icon';
import { parseNodeKey } from '@/lib/graph/types';
import { usePipeline } from './context';
import { AgentFields, EdgeDetails, MissingDetails, ModelFields, ProjectFields, TaskFields, ToolFields } from './Fields';
import { KIND_ICON, KIND_LABEL, nodeName } from './labels';
import type { Selection } from '@/lib/graph/types';

export const Inspector = forwardRef<HTMLElement, { selection: Selection; sheet?: boolean; onClose?: () => void }>(function Inspector(
  { selection, sheet = false, onClose },
  ref,
) {
  const { spec, catalog, graph, developer, select } = usePipeline();
  const node = selection?.type === 'node' ? graph.nodes.find((n) => n.key === selection.key) : undefined;
  const edge = selection?.type === 'edge' ? graph.edges.find((e) => e.key === selection.key) : undefined;

  let title = 'Project';
  let icon: Parameters<typeof Icon>[0]['name'] = 'cog';
  let body = <ProjectFields />;
  if (node) {
    const { kind, ref: id } = parseNodeKey(node.key);
    icon = KIND_ICON[kind];
    title = node.missing ? `Missing ${KIND_LABEL[kind].toLowerCase()}` : nodeName(spec, catalog, node.key);
    if (node.missing) body = <MissingDetails nodeKeyValue={node.key} />;
    else if (kind === 'task') body = <TaskFields taskId={id} />;
    else if (kind === 'agent') body = <AgentFields agentId={id} />;
    else if (kind === 'tool') body = <ToolFields toolId={id} />;
    else if (kind === 'model') body = <ModelFields />;
    else
      body = (
        <p className="ag-body" style={{ margin: 0 }}>
          {kind === 'input'
            ? 'The message you send the agent. Every step that waits for no other step receives it first.'
            : 'The result of the run: the output of every step that no other step waits for, in step order.'}
        </p>
      );
  } else if (edge) {
    icon = 'link';
    title = 'Connection';
    body = <EdgeDetails edge={edge} />;
  }

  return (
    <aside ref={ref} className={`pl-inspector${sheet ? ' pl-sheet' : ''}`} aria-label="Inspector" tabIndex={-1}>
      <div className="pl-panel-head">
        <Icon name={icon} size={15} />
        <span className="ag-h4 ag-grow ag-truncate" title={title}>
          {title}
        </span>
        {node && developer && node.ref && <span className="ag-mono ag-small ag-truncate" style={{ maxWidth: 120 }}>{node.ref}</span>}
        {selection && !sheet && (
          <button type="button" className="ag-iconbtn" onClick={() => select(null)} aria-label="Show project settings" title="Show project settings (Esc)">
            <Icon name="x" size={14} />
          </button>
        )}
        {sheet && (
          <button type="button" className="ag-iconbtn" onClick={onClose} aria-label="Close the inspector">
            <Icon name="x" size={14} />
          </button>
        )}
      </div>
      <div className="pl-panel-body">{body}</div>
    </aside>
  );
});
