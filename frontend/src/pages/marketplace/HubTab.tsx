// Marketplace → MatrixHub agents and MCP servers.
//
// MatrixHub is listed only when the operator has connected one (AG_MATRIX_HUB_URL); the
// entries are whatever the hub returns, read-only. Importing an entry is not available:
// the hub does not yet deliver a pinned, validated declarative specification, and this
// app never installs or runs downloaded code.

import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { marketplace } from '@/api/marketplace';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { EmptyState, ErrorState, Loading, Notice } from '@/components/ui/feedback';
import { Select } from '@/components/ui/forms';
import { KeyValue, Panel } from '@/components/ui/layout';
import { useCapabilities } from '@/lib/session';
import { useAsync } from '@/lib/useAsync';

const IMPORT_UNAVAILABLE =
  'Importing from MatrixHub is not available in this release. Catalogue entries are not yet delivered as pinned, validated specifications, and this app never installs or runs downloaded code.';

function NotConnected() {
  return (
    <EmptyState icon="store" title="MatrixHub is not connected to this server">
      The operator can connect a MatrixHub catalogue by setting <span className="ag-mono">AG_MATRIX_HUB_URL</span>. Until then there is nothing to
      list here — templates and tools are always available.
    </EmptyState>
  );
}

export function HubTab() {
  const { marketplace_available, frameworks } = useCapabilities();
  const [query, setQuery] = useState('');
  const [framework, setFramework] = useState('');
  const list = useAsync(
    () => (marketplace_available ? marketplace.hubAgents(query.trim(), framework) : Promise.resolve([])),
    [marketplace_available, query, framework],
  );
  if (!marketplace_available) return <NotConnected />;
  return (
    <div className="ag-stack" style={{ gap: 16 }}>
      <div className="ag-mk-toolbar">
        <div style={{ flex: '1 1 240px', maxWidth: 360 }}>
          <Input aria-label="Search MatrixHub" placeholder="Search MatrixHub" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <Select aria-label="Framework" value={framework} onChange={(e) => setFramework(e.target.value)} style={{ width: 'auto', minWidth: 160 }}>
          <option value="">All frameworks</option>
          {frameworks.map((f) => (
            <option key={f.id} value={f.id}>{f.id}</option>
          ))}
        </Select>
      </div>
      {list.loading && <Loading />}
      {list.error && <ErrorState error={list.error} onRetry={list.reload} />}
      {list.data?.length === 0 && <EmptyState icon="search" title="Nothing found on MatrixHub" />}
      {list.data && list.data.length > 0 && (
        <div className="ag-cards">
          {list.data.map((item) => (
            <Link key={item.id} to={`/marketplace/hub/${encodeURIComponent(item.id)}`} className="ag-card" style={{ textDecoration: 'none' }}>
              <span className="ag-h4">{item.name}</span>
              <span className="ag-small">{item.description}</span>
              <div style={{ flex: 1 }} />
              <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                <Pill>{item.framework}</Pill>
                {item.author && <Pill>by {item.author}</Pill>}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export function HubDetail() {
  const { hubId = '' } = useParams();
  const { marketplace_available } = useCapabilities();
  const entry = useAsync(() => (marketplace_available ? marketplace.hubAgent(hubId) : Promise.resolve(null)), [hubId, marketplace_available]);
  const back = (
    <Link to="/marketplace/hub" className="ag-link ag-small" style={{ alignSelf: 'flex-start' }}>
      <Icon name="arrow-l" size={12} /> MatrixHub
    </Link>
  );
  if (!marketplace_available) return <div className="ag-stack">{back}<NotConnected /></div>;
  if (entry.loading) return <Loading />;
  if (entry.error || !entry.data) return <div className="ag-stack">{back}<ErrorState error={entry.error} onRetry={entry.reload} /></div>;
  const item = entry.data;
  return (
    <div className="ag-stack" style={{ gap: 20 }}>
      {back}
      <div>
        <div className="ag-row" style={{ gap: 8, marginBottom: 6 }}><Pill>MatrixHub</Pill><Pill>{item.framework}</Pill></div>
        <h2 className="ag-h3" style={{ margin: 0 }}>{item.name}</h2>
        <div className="ag-mono ag-small" style={{ marginTop: 4 }}>{item.id}</div>
        <p className="ag-body" style={{ margin: '8px 0 0', maxWidth: 680 }}>{item.description}</p>
      </div>
      <div className="ag-split">
        <Panel title="Catalogue entry">
          <KeyValue
            rows={[
              ['Framework', item.framework],
              ['Author', item.author || '—'],
              ['Downloads', String(item.downloads ?? 0)],
              ['Clouds', item.hyperscalers?.length ? item.hyperscalers.join(', ') : '—'],
              ['Tags', item.tags?.length ? item.tags.join(', ') : '—'],
            ]}
          />
          <div className="ag-small" style={{ marginTop: 10 }}>
            These are the fields MatrixHub returned. It does not provide a manifest, versions or a README through this server.
          </div>
        </Panel>
        <Panel title="Import">
          <div className="ag-stack" style={{ gap: 10 }}>
            <Button variant="primary" disabled aria-describedby="hub-import-reason">Import as a new agent</Button>
            <div id="hub-import-reason" className="ag-small">{IMPORT_UNAVAILABLE}</div>
          </div>
        </Panel>
      </div>
    </div>
  );
}

export function McpTab() {
  const { marketplace_available } = useCapabilities();
  return (
    <div className="ag-stack" style={{ gap: 16, maxWidth: 760 }}>
      <EmptyState icon="layers" title="No MCP server catalogue on this server">
        {marketplace_available
          ? 'The connected MatrixHub lists agents only; it does not offer MCP servers through this server.'
          : 'MCP servers would come from a connected MatrixHub, and none is connected.'}
      </EmptyState>
      <Notice>
        Agents use the reviewed tools in the Tools tab. Connecting outside MCP servers to an agent is not available in this release.
      </Notice>
    </div>
  );
}
