// Marketplace: built-in templates, the reviewed tool catalogue, the MatrixHub catalogue
// (when the operator connected one) and MCP servers. Each tab and detail page has its own
// address, so it can be bookmarked and works with Back.
//
//   /marketplace/templates[/:templateId]   /marketplace/tools[/:toolName]
//   /marketplace/hub[/:hubId]              /marketplace/mcp
//
// v0.2 addresses (/templates, /templates/:id) arrive here as /marketplace[/:id].

import { Navigate, Route, Routes, useParams } from 'react-router-dom';
import { Page, PageHeader, RouteTabs } from '@/components/ui/layout';
import { useCapabilities } from '@/lib/session';
import { HubDetail, HubTab, McpTab } from './HubTab';
import { TemplateDetail, TemplatesTab } from './TemplatesTab';
import { ToolDetail, ToolsTab } from './ToolsTab';
import './marketplace.css';

export function MarketplacePage() {
  const { marketplace_available } = useCapabilities();
  return (
    <Page width={1180}>
      <PageHeader
        eyebrow="Marketplace"
        title="Templates and tools"
        subtitle="Ready-made agents, the tools agents can use, and the MatrixHub catalogue when this server is connected to one."
      />
      <div style={{ marginBottom: 20 }}>
        <RouteTabs
          items={[
            { to: '/marketplace/templates', label: 'Templates' },
            { to: '/marketplace/tools', label: 'Tools' },
            { to: '/marketplace/hub', label: marketplace_available ? 'MatrixHub' : 'MatrixHub · not connected' },
            { to: '/marketplace/mcp', label: 'MCP servers' },
          ]}
        />
      </div>
      <Routes>
        <Route index element={<Navigate to="templates" replace />} />
        <Route path="templates" element={<TemplatesTab />} />
        <Route path="templates/:templateId" element={<TemplateDetail />} />
        <Route path="tools" element={<ToolsTab />} />
        <Route path="tools/:toolName" element={<ToolDetail />} />
        <Route path="hub" element={<HubTab />} />
        <Route path="hub/:hubId" element={<HubDetail />} />
        <Route path="mcp" element={<McpTab />} />
        <Route path=":legacyId" element={<LegacyTemplate />} />
        <Route path="*" element={<Navigate to="templates" replace />} />
      </Routes>
    </Page>
  );
}

/** `/templates/:id` from v0.2 became `/marketplace/:id`: open that template. */
function LegacyTemplate() {
  const { legacyId = '' } = useParams();
  return <Navigate to={`/marketplace/templates/${encodeURIComponent(legacyId)}`} replace />;
}
