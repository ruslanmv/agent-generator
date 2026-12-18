// Export center › watsonx Orchestrate: the agent YAML a watsonx Orchestrate version
// produces, how to import it yourself (unverified), and the other runtime adapters'
// status. Nothing is sent to a tenant from here.

import { useState } from 'react';
import { agents } from '@/api/endpoints';
import type { Agent } from '@/api/types';
import { CodeView } from '@/components/files/CodeView';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Pill } from '@/components/primitives/Pill';
import { ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { CopyButton, Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { fs } from '@/lib/platform';
import { useCapabilities } from '@/lib/session';
import { shellQuote } from '@/lib/ship';
import { useAsync } from '@/lib/useAsync';
import { CodeCommands } from './parts';
import type { ShipVersion } from './useShip';

const RUNTIME_TARGETS = ['watsonx_orchestrate', 'azure_ai', 'homepilot'];

export function WatsonxSection({ agent, ship }: { agent: Agent; ship: ShipVersion }) {
  const capabilities = useCapabilities();
  const toast = useToast();
  const number = ship.number;
  const files = ship.files.data ?? [];
  const yamlPath = files.map((f) => f.path).filter((p) => !p.includes('/') && /\.ya?ml$/.test(p)).sort()[0] ?? null;
  const yaml = useAsync(
    () => (number && yamlPath ? agents.file(agent.id, yamlPath, number) : Promise.resolve(null)),
    [agent.id, number, yamlPath],
  );
  const [saveError, setSaveError] = useState<unknown>(null);
  const targets = capabilities.publish_targets.filter((t) => RUNTIME_TARGETS.includes(t.id));

  const save = async () => {
    if (!yaml.data || !yamlPath) return;
    setSaveError(null);
    try {
      await fs.saveFile(yamlPath, new TextEncoder().encode(yaml.data.content), 'application/yaml');
      toast(`Downloaded ${yamlPath}`);
    } catch (e) {
      setSaveError(e);
    }
  };

  return (
    <div className="ag-stack" style={{ gap: 20 }}>
      <Notice tone="warn" title="Not verified against a live tenant">
        This server generates the watsonx Orchestrate agent YAML but has never imported one into a watsonx Orchestrate tenant. Treat the steps below as
        guidance and check the result in your tenant.
      </Notice>

      <div className="ag-ship-grid">
        <Panel
          title={yamlPath ? <span className="ag-mono">{yamlPath}</span> : 'Agent definition'}
          actions={
            yaml.data && (
              <div className="ag-row" style={{ gap: 6 }}>
                <CopyButton text={yaml.data.content} />
                <Button size="sm" variant="ghost" onClick={() => void save()}>
                  <Icon name="download" size={13} /> Download
                </Button>
              </div>
            )
          }
        >
          {ship.files.loading && <Loading padded={false} />}
          {ship.files.error && <ErrorState error={ship.files.error} onRetry={ship.files.reload} />}
          {ship.files.data && !yamlPath && <div className="ag-small">Version {number} has no agent YAML file.</div>}
          {yaml.loading && <Loading padded={false} />}
          {yaml.error && <ErrorState error={yaml.error} onRetry={yaml.reload} />}
          {yaml.data && <CodeView content={yaml.data.content} language="yaml" label={yamlPath ?? 'agent definition'} maxHeight={420} />}
          <InlineError error={saveError} />
        </Panel>

        <Panel title="Import it yourself">
          <div className="ag-stack" style={{ gap: 12 }}>
            <div className="ag-small">
              With IBM's watsonx Orchestrate ADK command-line tool installed and signed in to your tenant (see IBM's documentation), in the folder where you
              saved the file:
            </div>
            <CodeCommands title="Command (unverified)">{`orchestrate agents import -f ${shellQuote(yamlPath ?? 'agent.yaml')}\n`}</CodeCommands>
            <ul className="ag-small" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
              <li>
                The <span className="ag-mono">tools</span> list holds tool names only. Each tool must already exist in the tenant; their code is not part of
                the file.
              </li>
              <li>
                The <span className="ag-mono">llm</span> value must name a model your tenant offers.
              </li>
              <li>
                <span className="ag-mono">knowledge_base</span> is empty: documents uploaded here are not exported to watsonx Orchestrate.
              </li>
              <li>No credential or secret is written into the file.</li>
            </ul>
          </div>
        </Panel>
      </div>

      <Panel title="Runtime adapters on this server" padded={false}>
        {targets.map((t) => (
          <div key={t.id} className="ag-target-row">
            <div>
              <div className="ag-target-name">{t.name}</div>
              <div className="ag-target-id">{t.id}</div>
            </div>
            <div>{t.available ? <Pill variant="ok">available</Pill> : <Pill>not available</Pill>}</div>
            <div className="ag-target-reason">{t.available ? t.description : t.reason}</div>
            <div />
          </div>
        ))}
      </Panel>
    </div>
  );
}
