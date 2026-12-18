// Export center › All targets: every export and deployment target the product knows,
// grouped, with what this server really does for each and, when it does not, why.

import { Link } from 'react-router-dom';
import type { Agent, PublishTarget } from '@/api/types';
import { Button } from '@/components/primitives/Button';
import { Pill } from '@/components/primitives/Pill';
import { Panel } from '@/components/ui/layout';
import { destination, destinationPath } from '@/lib/navigation';
import { useCapabilities } from '@/lib/session';
import type { ExportTab } from './useShip';

const CATEGORIES: { id: string; label: string }[] = [
  { id: 'hosted', label: 'Hosted on this server' },
  { id: 'download', label: 'Downloads' },
  { id: 'repository', label: 'Code repositories' },
  { id: 'container', label: 'Containers' },
  { id: 'space', label: 'Spaces' },
  { id: 'storage', label: 'Object storage' },
  { id: 'runtime', label: 'Agent runtimes' },
  { id: 'catalogue', label: 'Catalogues' },
  { id: 'protocol', label: 'Protocols' },
];

/** Where in the product a target's own workflow (or its manual alternative) lives. */
type Action = { label: string } & ({ tab: ExportTab } | { to: string });

function action(target: PublishTarget, agent: Agent, framework: string | undefined): Action | null {
  switch (target.id) {
    case 'api':
      return target.available ? { tab: 'api', label: 'Publish' } : null;
    case 'download':
    case 'vscode':
    case 'colab':
      return { tab: 'download', label: 'Download' };
    case 'github':
    case 'gitlab':
    case 's3':
    case 'azure_blob':
    case 'gcs':
      return { tab: 'download', label: 'Download instead' };
    case 'huggingface':
      return { tab: 'huggingface', label: 'Prepare a Space' };
    case 'docker_registry':
      return { to: destinationPath(destination('runtime'), agent.id), label: 'Build it yourself' };
    case 'watsonx_orchestrate':
      return framework === 'watsonx_orchestrate' ? { tab: 'watsonx', label: 'Agent YAML' } : null;
    default:
      return null;
  }
}

export function TargetMatrix({ agent, framework, onTab }: { agent: Agent; framework: string | undefined; onTab: (tab: ExportTab) => void }) {
  const capabilities = useCapabilities();
  const targets = capabilities.publish_targets;
  const known = new Set(CATEGORIES.map((c) => c.id));
  const groups = [
    ...CATEGORIES,
    ...[...new Set(targets.map((t) => t.category).filter((c) => !known.has(c)))].map((id) => ({ id, label: id })),
  ];
  const available = targets.filter((t) => t.available).length;

  return (
    <div className="ag-stack" style={{ gap: 16 }}>
      <div className="ag-small">
        {available} of {targets.length} targets work on this server. The others are listed with what is missing; nothing here is simulated.
      </div>
      <Panel title="Container builds" padded>
        <div className="ag-row" style={{ gap: 10, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          {capabilities.container_builds.available ? <Pill variant="ok">available</Pill> : <Pill>not available</Pill>}
          <span className="ag-target-reason" style={{ flex: '1 1 320px' }}>
            {capabilities.container_builds.available ? 'This server builds container images.' : capabilities.container_builds.reason}
          </span>
        </div>
      </Panel>
      {groups.map((group) => {
        const rows = targets.filter((t) => t.category === group.id);
        if (rows.length === 0) return null;
        return (
          <Panel key={group.id} title={group.label} padded={false}>
            {rows.map((t) => {
              const link = action(t, agent, framework);
              return (
                <div key={t.id} className="ag-target-row">
                  <div>
                    <div className="ag-target-name">{t.name}</div>
                    <div className="ag-target-id">{t.id}</div>
                  </div>
                  <div>{t.available ? <Pill variant="ok">available</Pill> : <Pill>not available</Pill>}</div>
                  <div className="ag-target-reason">
                    {t.description}
                    {!t.available && t.reason && <div style={{ marginTop: 4 }}>{t.reason}</div>}
                  </div>
                  <div>
                    {link && 'to' in link && (
                      <Link to={link.to} className="ag-btn ag-btn-ghost ag-btn-sm">
                        {link.label}
                      </Link>
                    )}
                    {link && 'tab' in link && (
                      <Button size="sm" variant="ghost" onClick={() => onTab(link.tab)}>
                        {link.label}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </Panel>
        );
      })}
    </div>
  );
}
