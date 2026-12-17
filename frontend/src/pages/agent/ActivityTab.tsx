import { RunList } from '@/components/run/RunList';
import { Page } from '@/components/ui/layout';
import type { AgentTabProps } from './AgentWorkspace';

export function ActivityTab({ agent }: AgentTabProps) {
  return (
    <Page>
      <RunList agentId={agent.id} showAgent={false} />
    </Page>
  );
}
