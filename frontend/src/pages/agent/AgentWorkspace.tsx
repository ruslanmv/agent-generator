// One project: header, setup checklist and its tabs. On phones the header folds into the
// top bar: the agent's name there opens a menu with the tabs and actions (AgentTitleMenu).

import { Link, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import type { Agent } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Pill } from '@/components/primitives/Pill';
import { MobileHeaderSlot } from '@/components/shell/MobileHeader';
import { ErrorState, Loading, Notice } from '@/components/ui/feedback';
import { RouteTabs } from '@/components/ui/layout';
import { timeAgo } from '@/lib/format';
import { destination, destinationPath, PROJECT_TABS, projectPath, type DestinationId } from '@/lib/navigation';
import { usePrefs } from '@/lib/prefs';
import { useSelectProject } from '@/lib/project-context';
import { useAsync } from '@/lib/useAsync';
import { useDocumentTitle } from '@/lib/use-document-title';
import { tokens } from '@/styles/tokens';
import { ActivityTab } from './ActivityTab';
import { AgentTitleMenu } from './AgentTitleMenu';
import { ChatTab } from './ChatTab';
import { FilesTab } from './FilesTab';
import { KnowledgeTab } from './KnowledgeTab';
import { OverviewTab } from './OverviewTab';
import { SettingsTab } from './SettingsTab';
import { ToolsTab } from './ToolsTab';
import { VersionsTab } from './VersionsTab';
import { WorkflowTab } from './WorkflowTab';

export interface AgentTabProps {
  agent: Agent;
  /** Replace the agent after a change the server returned. */
  onAgent: (agent: Agent) => void;
  reload: () => void;
}

const QUICK: DestinationId[] = ['run', 'pipeline', 'test', 'export'];

export function AgentWorkspace() {
  const { agentId = '' } = useParams();
  useSelectProject(agentId);
  const state = useAsync(() => agents.get(agentId), [agentId]);
  const { developer } = usePrefs();
  const location = useLocation();
  useDocumentTitle(state.data?.name);

  if (state.loading) return <div className="ag-page"><Loading label="Loading project…" /></div>;
  if (state.error || !state.data) {
    return (
      <div className="ag-page" style={{ maxWidth: 720 }}>
        <ErrorState error={state.error ?? 'Not found'} onRetry={state.reload} title="Couldn't open this project" />
        <p className="ag-body" style={{ marginTop: 16 }}>
          <Link to="/projects" className="ag-link">Back to Projects</Link>
        </p>
      </div>
    );
  }

  const agent = state.data;
  const props: AgentTabProps = { agent, onAgent: (a) => state.setData(a), reload: state.reload };
  // Which tab is open ('' for Overview): on phones only Overview keeps the header block.
  const base = projectPath(agent.id);
  const tab = location.pathname.startsWith(base) ? location.pathname.slice(base.length).replace(/^\//, '').split('/')[0] : '';

  return (
    <div className={tab === 'chat' ? 'ag-workspace ag-workspace-fill' : 'ag-workspace'} style={{ display: 'flex', flexDirection: 'column', minHeight: '100%' }}>
      <MobileHeaderSlot slot="title">
        <AgentTitleMenu agent={agent} />
      </MobileHeaderSlot>
      {tab && <h1 className="ag-sr-only ag-workspace-mobile-h1">{agent.name}</h1>}
      <div className={tab ? 'ag-workspace-head ag-workspace-head-tab' : 'ag-workspace-head'} style={{ borderBottom: `1px solid ${tokens.border}`, background: tokens.panel }}>
        <div className="ag-row" style={{ flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' }}>
          <div style={{ flex: '1 1 320px', minWidth: 0 }}>
            <div className="ag-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <h1 className="ag-h2" style={{ margin: 0 }}>{agent.name}</h1>
              <Pill mono>v{agent.version ?? '–'}</Pill>
              {agent.runnable ? <Pill variant="ok">ready to run</Pill> : <Pill variant="warn">export only</Pill>}
              {agent.published && <Pill variant="accent">published</Pill>}
            </div>
            <div className="ag-body" style={{ color: tokens.ink3, margin: '6px 0 0', maxWidth: 760 }}>
              {agent.description || 'No description.'} <span className="ag-small">· updated {timeAgo(agent.updated_at)}</span>
            </div>
            {developer && <div className="ag-mono ag-small" style={{ marginTop: 4 }}>{agent.framework} · {agent.id}</div>}
          </div>
          <div className="ag-row ag-workspace-actions" style={{ gap: 6, flexWrap: 'wrap' }}>
            {QUICK.map((id) => {
              const d = destination(id);
              const primary = id === 'run';
              return (
                <Link
                  key={id}
                  to={destinationPath(d, agent.id)}
                  className={`ag-btn ag-btn-sm ${primary ? 'ag-btn-primary' : 'ag-btn-ghost'}`}
                  title={d.description}
                >
                  <Icon name={d.icon} size={13} /> {d.label}
                </Link>
              );
            })}
          </div>
        </div>
        <div className="ag-workspace-tabs" style={{ marginTop: 14 }}>
          <RouteTabs
            items={PROJECT_TABS.map((t) => ({
              to: projectPath(agent.id, t.path),
              label: t.label,
              end: t.path === '',
              badge: t.id === 'knowledge' && agent.knowledge_files ? <Pill>{agent.knowledge_files}</Pill> : undefined,
            }))}
          />
        </div>
      </div>

      {agent.setup_needed.length > 0 && (
        <div className="ag-workspace-notice">
          <Notice tone="warn" title="Finish setting up this agent">
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {agent.setup_needed.map((item) => (
                <li key={item}>
                  {item} <SetupLink item={item} agentId={agent.id} />
                </li>
              ))}
            </ul>
          </Notice>
        </div>
      )}

      <div className="ag-workspace-body" style={{ flex: 1, minHeight: 0 }}>
        <Routes>
          <Route index element={<OverviewTab {...props} />} />
          <Route path="chat" element={<ChatTab {...props} />} />
          <Route path="knowledge" element={<KnowledgeTab {...props} />} />
          <Route path="tools" element={<ToolsTab {...props} />} />
          <Route path="workflow" element={<WorkflowTab {...props} />} />
          <Route path="files" element={<FilesTab {...props} />} />
          <Route path="versions" element={<VersionsTab {...props} />} />
          <Route path="activity" element={<ActivityTab {...props} />} />
          <Route path="settings" element={<SettingsTab {...props} />} />
          <Route path="*" element={<Navigate to={projectPath(agent.id)} replace />} />
        </Routes>
      </div>
    </div>
  );
}

function SetupLink({ item, agentId }: { item: string; agentId: string }) {
  const lower = item.toLowerCase();
  const tab = lower.includes('document')
    ? 'knowledge'
    : lower.includes('secret')
      ? 'tools'
      : lower.includes('model') || lower.includes('connection')
        ? 'settings'
        : null;
  if (!tab) return null;
  return (
    <Link to={projectPath(agentId, tab)} className="ag-link" style={{ marginLeft: 4 }}>
      Fix <Icon name="arrow" size={10} />
    </Link>
  );
}
