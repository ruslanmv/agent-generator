import { RunList } from '@/components/run/RunList';
import { Page, PageHeader } from '@/components/ui/layout';

export function ActivityPage() {
  return (
    <Page>
      <PageHeader title="Activity" subtitle="Every run of your agents: chats, API calls and their results." />
      <RunList />
    </Page>
  );
}
