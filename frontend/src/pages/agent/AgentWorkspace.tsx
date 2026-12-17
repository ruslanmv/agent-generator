// One agent: header, setup checklist and the six tabs.

import { Link, Navigate, Route, Routes, useParams } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import type { Agent } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Pill } from '@/components/primitives/Pill';
import { ErrorState, Loading, Notice } from '@/components/ui/feedback';
import { RouteTabs } from '@/components/ui/layout';
import { timeAgo } from '@/lib/format';
import { usePrefs } from '@/lib/prefs';
import { useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';
import { ActivityTab } from './ActivityTab';
import { ChatTab } from './ChatTab';
import { KnowledgeTab } from './KnowledgeTab';
import { SettingsTab } from './SettingsTab';
import { ToolsTab } from './ToolsTab';
import { WorkflowTab } from './WorkflowTab';

export interface AgentTabProps {
  agent: Agent;
  /** Replace the agent after a change the server returned. */
  onAgent: (agent: Agent) => void;
  reload: () => void;
}

export function AgentWorkspace() {
  const { agentId = '' } = useParams();
  const state = useAsync(() => agents.get(agentId), [agentId]);
  const { developer } = usePrefs();

  if (state.loading) return <div className="ag-page"><Loading label="Loading agent…" /></div>;
  if (state.error || !state.data) {
    return (
      <div className="ag-page" style={{ maxWidth: 720 }}>
        <ErrorState error={state.error ?? 'Not found'} onRetry={state.reload} title="Couldn't open this agent" />
        <p className="ag-body" style={{ marginTop: 16 }}>
          <Link to="/agents" style={{ color: tokens.accent }}>Back to My Agents</Link>
        </p>
      </div>
    );
  }

  const agent = state.data;
  const base = `/agents/${agent.id}`;
  const props: AgentTabProps = { agent, onAgent: (a) => state.setData(a), reload: state.reload };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100%' }}>
      <div style={{ padding: '22px 28px 0', borderBottom: `1px solid ${tokens.border}`, background: '#fff' }}>
        <Link to="/agents" className="ag-small" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginBottom: 8 }}>
          <Icon name="arrow-l" size={11} /> My Agents
        </Link>
        <div className="ag-row" style={{ flexWrap: 'wrap', gap: 10, alignItems: 'baseline' }}>
          <h1 className="ag-h2" style={{ margin: 0 }}>{agent.name}</h1>
          <Pill>v{agent.version ?? '–'}</Pill>
          {agent.runnable ? <Pill variant="ok">ready to run</Pill> : <Pill variant="warn">export only</Pill>}
          {agent.published && <Pill variant="accent">published</Pill>}
          {developer && <span className="ag-mono ag-small">{agent.framework} · {agent.id}</span>}
        </div>
        <div className="ag-body" style={{ color: tokens.ink3, margin: '6px 0 14px', maxWidth: 760 }}>
          {agent.description || 'No description.'}{' '}
          <span className="ag-small">· updated {timeAgo(agent.updated_at)}</span>
        </div>
        <RouteTabs
          items={[
            { to: base, label: 'Chat', end: true },
            { to: `${base}/knowledge`, label: 'Knowledge', badge: agent.knowledge_files ? <Pill>{agent.knowledge_files}</Pill> : undefined },
            { to: `${base}/tools`, label: 'Tools' },
            { to: `${base}/workflow`, label: 'Workflow' },
            { to: `${base}/activity`, label: 'Activity' },
            { to: `${base}/settings`, label: 'Settings' },
          ]}
        />
      </div>

      {agent.setup_needed.length > 0 && (
        <div style={{ padding: '14px 28px 0' }}>
          <Notice tone="warn" title="Finish setting up this agent">
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {agent.setup_needed.map((item) => (
                <li key={item}>
                  {item} <SetupLink item={item} base={base} />
                </li>
              ))}
            </ul>
          </Notice>
        </div>
      )}

      <div className="ag-workspace-body" style={{ flex: 1, minHeight: 0 }}>
        <Routes>
          <Route index element={<ChatTab {...props} />} />
          <Route path="knowledge" element={<KnowledgeTab {...props} />} />
          <Route path="tools" element={<ToolsTab {...props} />} />
          <Route path="workflow" element={<WorkflowTab {...props} />} />
          <Route path="activity" element={<ActivityTab {...props} />} />
          <Route path="settings" element={<SettingsTab {...props} />} />
          <Route path="*" element={<Navigate to={base} replace />} />
        </Routes>
      </div>
    </div>
  );
}

function SetupLink({ item, base }: { item: string; base: string }) {
  const lower = item.toLowerCase();
  const to = lower.includes('document')
    ? `${base}/knowledge`
    : lower.includes('secret')
      ? `${base}/tools`
      : lower.includes('model') || lower.includes('connection')
        ? `${base}/settings`
        : null;
  if (!to) return null;
  return (
    <Link to={to} style={{ color: tokens.accent, marginLeft: 4 }}>
      Fix <Icon name="arrow" size={10} />
    </Link>
  );
}
