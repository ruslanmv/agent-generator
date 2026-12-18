// Marketplace → Tools: the reviewed tool catalogue this server's runtime offers. Agents get
// tools in Create, in the Pipeline editor or in an agent's Tools tab; their permissions
// follow from the tools they have, never from what a model asks for.

import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { CatalogTool } from '@/api/marketplace';
import { Icon } from '@/components/icons/Icon';
import { Checkbox, Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { EmptyState, Notice } from '@/components/ui/feedback';
import { KeyValue, Panel } from '@/components/ui/layout';
import { useCapabilities } from '@/lib/session';

type Facet = 'network' | 'writes' | 'requires_approval' | 'needs_knowledge';

const FACETS: { id: Facet; label: string }[] = [
  { id: 'network', label: 'Uses the internet' },
  { id: 'writes', label: 'Changes outside systems' },
  { id: 'requires_approval', label: 'Asks before running' },
  { id: 'needs_knowledge', label: 'Reads your documents' },
];

export function ToolFlags({ tool }: { tool: CatalogTool }) {
  return (
    <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
      <Pill variant={tool.network ? 'accent' : 'default'}>{tool.network ? 'internet' : 'no internet'}</Pill>
      <Pill variant={tool.writes ? 'warn' : 'default'}>{tool.writes ? 'changes outside systems' : 'read only'}</Pill>
      {tool.requires_approval && <Pill variant="warn">asks before running</Pill>}
      {tool.needs_knowledge && <Pill>your documents</Pill>}
      {tool.credentials.map((c) => <Pill key={c} mono>needs {c}</Pill>)}
    </div>
  );
}

const WHERE = 'Tools are added to an agent in Create, in the Pipeline editor or in the agent’s Tools tab. An agent may reach the internet or change outside systems only when one of its tools needs it.';

export function ToolsTab() {
  const { tools } = useCapabilities();
  const [query, setQuery] = useState('');
  const [facets, setFacets] = useState<Set<Facet>>(new Set());
  const q = query.trim().toLowerCase();
  const shown = tools.filter(
    (t) =>
      [...facets].every((f) => t[f]) &&
      (!q || `${t.name} ${t.title} ${t.description}`.toLowerCase().includes(q)),
  );
  const toggle = (f: Facet) =>
    setFacets((current) => {
      const next = new Set(current);
      if (next.has(f)) next.delete(f);
      else next.add(f);
      return next;
    });

  return (
    <div className="ag-stack" style={{ gap: 16 }}>
      <div className="ag-small" style={{ maxWidth: 760 }}>{WHERE}</div>
      <div className="ag-mk-toolbar">
        <div style={{ flex: '1 1 240px', maxWidth: 360 }}>
          <Input aria-label="Search tools" placeholder="Search tools" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="ag-row" role="group" aria-label="Filter tools" style={{ flexWrap: 'wrap', gap: 14 }}>
          {FACETS.map((f) => (
            <label key={f.id} className="ag-row" style={{ gap: 6, fontSize: 13, cursor: 'pointer' }}>
              <Checkbox checked={facets.has(f.id)} onChange={() => toggle(f.id)} label={f.label} />
              <span aria-hidden="true">{f.label}</span>
            </label>
          ))}
        </div>
        <span className="ag-small" aria-live="polite">{shown.length} of {tools.length}</span>
      </div>
      {tools.length === 0 ? (
        <EmptyState icon="tool" title="This server offers no tools" />
      ) : shown.length === 0 ? (
        <EmptyState icon="search" title="No tool matches">Clear a filter or try another word.</EmptyState>
      ) : (
        <div className="ag-cards">
          {shown.map((t) => (
            <Link key={t.name} to={`/marketplace/tools/${encodeURIComponent(t.name)}`} className="ag-card" style={{ textDecoration: 'none' }}>
              <div className="ag-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <span className="ag-h4" style={{ fontSize: 15 }}>{t.title}</span>
                <Icon name="tool" size={14} />
              </div>
              <span className="ag-mono ag-small">{t.name}</span>
              <span className="ag-body" style={{ fontSize: 13 }}>{t.description}</span>
              <div style={{ flex: 1 }} />
              <ToolFlags tool={t} />
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

interface SchemaProperty {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  items?: { type?: string };
}

function typeOf(p: SchemaProperty): string {
  const base = Array.isArray(p.type) ? p.type.join(' | ') : p.type ?? 'any';
  return base === 'array' && p.items?.type ? `array of ${p.items.type}` : base;
}

export function ToolDetail() {
  const { toolName = '' } = useParams();
  const { tools } = useCapabilities();
  const tool = tools.find((t) => t.name === toolName);
  const back = (
    <Link to="/marketplace/tools" className="ag-link ag-small" style={{ alignSelf: 'flex-start' }}>
      <Icon name="arrow-l" size={12} /> All tools
    </Link>
  );
  if (!tool) {
    return (
      <div className="ag-stack">
        {back}
        <EmptyState icon="tool" title="This server has no such tool">It may have been removed from the catalogue.</EmptyState>
      </div>
    );
  }
  const schema = tool.parameters as { properties?: Record<string, SchemaProperty>; required?: string[] };
  const properties = Object.entries(schema.properties ?? {});
  const required = new Set(schema.required ?? []);
  return (
    <div className="ag-stack" style={{ gap: 20 }}>
      {back}
      <div>
        <h2 className="ag-h3" style={{ margin: 0 }}>{tool.title}</h2>
        <div className="ag-mono ag-small" style={{ marginTop: 4 }}>{tool.name}</div>
        <p className="ag-body" style={{ margin: '8px 0 0', maxWidth: 680 }}>{tool.description}</p>
        <div style={{ marginTop: 10 }}><ToolFlags tool={tool} /></div>
      </div>
      <div className="ag-split">
        <Panel title="Parameters" padded={false}>
          {properties.length === 0 ? (
            <div className="ag-small" style={{ padding: 16 }}>This tool takes no parameters.</div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="ag-table">
                <thead>
                  <tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Description</th></tr>
                </thead>
                <tbody>
                  {properties.map(([name, p]) => (
                    <tr key={name}>
                      <td className="ag-mono" style={{ whiteSpace: 'nowrap' }}>
                        {name}
                        {required.has(name) && <span className="ag-small"> · required</span>}
                      </td>
                      <td className="ag-mono ag-small" style={{ whiteSpace: 'nowrap' }}>{typeOf(p)}</td>
                      <td style={{ minWidth: 200 }}>
                        {p.description ?? ''}
                        {p.enum && <div className="ag-small">One of: {p.enum.map(String).join(', ')}</div>}
                        {(p.minimum !== undefined || p.maximum !== undefined) && (
                          <div className="ag-small">Range: {p.minimum ?? '…'} to {p.maximum ?? '…'}</div>
                        )}
                        {p.default !== undefined && <div className="ag-small">Default: {JSON.stringify(p.default)}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        <div className="ag-stack" style={{ gap: 16, minWidth: 0 }}>
          <Panel title="Details">
            <KeyValue
              rows={[
                ['Returns', tool.returns],
                ['Credentials', tool.credentials.length ? tool.credentials.join(', ') : 'None'],
                ['Restrictions', tool.restrictions || 'None'],
                ['Approval', tool.requires_approval ? 'Always waits for a person to approve each call' : 'Runs without asking (you can still require approval per agent)'],
              ]}
            />
          </Panel>
          <Notice>{WHERE}</Notice>
        </div>
      </div>
    </div>
  );
}
