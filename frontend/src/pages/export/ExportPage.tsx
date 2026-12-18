// Export center for one project (UX-15/16/18/27): pick a version, then download it in a
// format, preview its files, publish it as an API endpoint, prepare a Hugging Face Space,
// import a watsonx Orchestrate definition, or see every target and what is missing.

import { Link } from 'react-router-dom';
import type { Agent } from '@/api/types';
import { FileExplorer } from '@/components/files/FileExplorer';
import { Icon } from '@/components/icons/Icon';
import { ProjectScope } from '@/components/shell/ProjectScope';
import { Notice } from '@/components/ui/feedback';
import { Page, PageHeader, Tabs } from '@/components/ui/layout';
import { destination, destinationPath, projectPath } from '@/lib/navigation';
import { ApiPublishWizard } from './ApiPublishWizard';
import { DownloadSection } from './DownloadSection';
import { HuggingFaceWizard } from './HuggingFaceWizard';
import { TargetMatrix } from './TargetMatrix';
import { useExportTab, useShipVersion, type ExportTab } from './useShip';
import { VersionPicker } from './parts';
import { WatsonxSection } from './WatsonxSection';
import './export.css';

export function ExportPage() {
  return (
    <ProjectScope section="export">
      {({ agent, setAgent, reload }) => <ExportCenter key={agent.id} agent={agent} setAgent={setAgent} reload={reload} />}
    </ProjectScope>
  );
}

function ExportCenter({ agent, setAgent, reload }: { agent: Agent; setAgent: (agent: Agent) => void; reload: () => void }) {
  const ship = useShipVersion(agent);
  const [requested, setTab] = useExportTab();
  const framework = ship.detail.data?.spec.framework;
  const watsonx = framework === 'watsonx_orchestrate';
  const tab: ExportTab = requested === 'watsonx' && framework && !watsonx ? 'download' : requested;

  const items: { id: ExportTab; label: string }[] = [
    { id: 'download', label: 'Download' },
    { id: 'preview', label: 'Files' },
    { id: 'api', label: 'API endpoint' },
    { id: 'huggingface', label: 'Hugging Face' },
    ...(watsonx || tab === 'watsonx' ? [{ id: 'watsonx' as const, label: 'watsonx Orchestrate' }] : []),
    { id: 'targets', label: 'All targets' },
  ];

  return (
    <Page width={1320}>
      <PageHeader
        eyebrow="Export"
        title={`Export ${agent.name}`}
        subtitle="Everything here is built from one immutable version. Choose it first; each download, endpoint and bundle states which version it came from."
        actions={
          <>
            <Link to={projectPath(agent.id, 'versions')} className="ag-btn ag-btn-ghost ag-btn-sm">
              <Icon name="history" size={13} /> Versions
            </Link>
            <Link to={destinationPath(destination('runtime'), agent.id)} className="ag-btn ag-btn-ghost ag-btn-sm">
              <Icon name="cube" size={13} /> Container workspace
            </Link>
          </>
        }
      />
      {ship.versions.data?.length === 0 ? (
        <Notice>This project has no saved version yet. Generate one first.</Notice>
      ) : (
        <>
          <VersionPicker agent={agent} ship={ship} />
          <Tabs value={tab} onChange={setTab} items={items} />
          <div className="ag-ship-section" role="tabpanel" aria-label={items.find((i) => i.id === tab)?.label}>
            {tab === 'download' && <DownloadSection agent={agent} ship={ship} setAgent={setAgent} />}
            {tab === 'preview' &&
              (ship.number ? (
                <FileExplorer key={ship.number} agentId={agent.id} version={ship.number} height={640} />
              ) : (
                <Notice>This project has no saved version.</Notice>
              ))}
            {tab === 'api' && <ApiPublishWizard agent={agent} ship={ship} reload={reload} />}
            {tab === 'huggingface' && <HuggingFaceWizard agent={agent} ship={ship} />}
            {tab === 'watsonx' && <WatsonxSection agent={agent} ship={ship} />}
            {tab === 'targets' && <TargetMatrix agent={agent} framework={framework} onTab={setTab} />}
          </div>
        </>
      )}
    </Page>
  );
}
