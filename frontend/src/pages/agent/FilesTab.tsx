// Generated project files of one version: tree, search, viewer, copy and download.

import { Link, useSearchParams } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import { FileExplorer } from '@/components/files/FileExplorer';
import { Icon } from '@/components/icons/Icon';
import { EmptyState } from '@/components/ui/feedback';
import { Field, Select } from '@/components/ui/forms';
import { Page } from '@/components/ui/layout';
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
