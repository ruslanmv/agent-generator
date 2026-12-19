// The agent's code: what you get, how to download and run it, then the generated files of one
// version (tree, search, viewer, copy and download).

import { Link, useSearchParams } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import { FileExplorer } from '@/components/files/FileExplorer';
import { Icon } from '@/components/icons/Icon';
import { EmptyState } from '@/components/ui/feedback';
import { Field, Select } from '@/components/ui/forms';
import { Page, Panel } from '@/components/ui/layout';
import { destination, destinationPath, projectPath } from '@/lib/navigation';
import { useAsync } from '@/lib/useAsync';
import type { AgentTabProps } from './AgentWorkspace';

export function FilesTab({ agent }: AgentTabProps) {
  const [params, setParams] = useSearchParams();
  const versions = useAsync(() => agents.versions(agent.id), [agent.id, agent.version]);
  const requested = Number(params.get('version')) || null;
  const known = versions.data?.some((v) => v.number === requested);
  const number = requested && (known || !versions.data) ? requested : agent.version;

  if (!number) {
    return (
      <Page>
        <EmptyState icon="doc" title="No generated files">
          This agent has no saved version, so nothing has been generated yet.
        </EmptyState>
      </Page>
    );
  }

  const choose = (n: number) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (n === agent.version) next.delete('version');
        else next.set('version', String(n));
        return next;
      },
      { replace: true },
    );

  return (
    <Page width={1320}>
      <div style={{ marginBottom: 16 }}>
        <CodeOwnership agent={agent} version={number} />
      </div>
      <div className="ag-version-bar">
        <Field label="Version" htmlFor="files-version">
          <Select id="files-version" value={number} onChange={(e) => choose(Number(e.target.value))}>
            {(versions.data?.map((v) => ({ id: v.id, number: v.number })) ?? [{ id: 'current', number }]).map((v) => (
              <option key={v.id} value={v.number}>
                Version {v.number}
                {v.number === agent.version ? ' (current)' : ''}
              </option>
            ))}
          </Select>
        </Field>
        <div className="ag-small ag-grow" style={{ minWidth: 220, paddingBottom: 8 }}>
          Generated from the approved specification of this version. Files are read-only; edit the specification to create a new version.
        </div>
        <div className="ag-row" style={{ gap: 6, paddingBottom: 2, flexWrap: 'wrap' }}>
          <Link to={projectPath(agent.id, 'versions')} className="ag-btn ag-btn-ghost ag-btn-sm">
            <Icon name="history" size={13} /> Compare versions
          </Link>
          <Link to={`${destinationPath(destination('export'), agent.id)}?version=${number}`} className="ag-btn ag-btn-ghost ag-btn-sm">
            <Icon name="download" size={13} /> Export
          </Link>
        </div>
      </div>
      <FileExplorer agentId={agent.id} version={number} />
    </Page>
  );
}

const FRAMEWORK_NAMES: Record<string, string> = {
  langgraph: 'LangGraph',
  crewai: 'CrewAI',
  crewai_flow: 'CrewAI Flow',
  react: 'ReAct',
  watsonx_orchestrate: 'watsonx Orchestrate',
};

/** What the download contains and how to run it: the code is the user's to keep and change. */
function CodeOwnership({ agent, version }: { agent: AgentTabProps['agent']; version: number }) {
  const framework = FRAMEWORK_NAMES[agent.framework] ?? agent.framework;
  const download = `${destinationPath(destination('export'), agent.id)}?version=${version}`;
  return (
    <Panel
      title="Your agent's code"
      actions={
        <Link to={download} className="ag-btn ag-btn-primary ag-btn-sm" title="Download a ZIP, open it in VS Code or Colab, or prepare a Space (Export)">
          <Icon name="download" size={13} /> Download code
        </Link>
      }
    >
      <div className="ag-stack" style={{ gap: 10 }}>
        {agent.runnable ? (
          <p className="ag-body" style={{ margin: 0 }}>
            A complete Python project ({framework}) generated from version {version}: the agent, its approved specification, the same
            runtime this app uses, a README, a Dockerfile and an offline test. It has no dependency on this service, and no credentials
            are included: <span className="ag-mono">.env.example</span> lists the settings to fill in.
          </p>
        ) : (
          <p className="ag-body" style={{ margin: 0 }}>
            A {framework} project generated from version {version}. This server runs only LangGraph agents, so download the code and run
            it in your own {framework} environment. No credentials are included.
          </p>
        )}
        {agent.runnable && (
          <details className="ag-code-howto">
            <summary>Run it on your computer</summary>
            <ol className="ag-small" style={{ margin: '8px 0 0', paddingLeft: 18 }}>
              <li>Download the ZIP and unpack it.</li>
              <li>Create a Python virtual environment and install the project, as its README.md shows.</li>
              <li>
                Copy <span className="ag-mono">.env.example</span> to <span className="ag-mono">.env</span> and fill in an
                OpenAI-compatible model endpoint (a local model works).
              </li>
              <li>Run a request, or start an interactive chat, with the commands in the README.</li>
            </ol>
          </details>
        )}
        <div className="ag-small">
          To change the agent here, use Configure, Tools or the Pipeline: each saved change creates a new version and regenerates
          these files. The downloaded code is yours to edit as you like.
        </div>
      </div>
    </Panel>
  );
}
