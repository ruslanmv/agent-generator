// Settings: model providers, general and account preferences, defaults for new agents,
// templates, shortcuts, data and privacy, account, server information and (administrators)
// the audit log. Each section has its own address.

import { Navigate, Route, Routes } from 'react-router-dom';
import { Page, PageHeader, RouteTabs, type TabItem } from '@/components/ui/layout';
import { useSession } from '@/lib/session';
import { AboutSettings } from './AboutSettings';
import { AccountSettings } from './AccountSettings';
import { AuditSettings } from './AuditSettings';
import { DataSettings } from './DataSettings';
import { DefaultsSettings } from './DefaultsSettings';
import { GeneralSettings } from './GeneralSettings';
import { ModelSettings } from './ModelSettings';
import { ShortcutsSettings } from './ShortcutsSettings';
import { TemplatesSettings } from './TemplatesSettings';
import './settings.css';

export function SettingsPage() {
  const { user } = useSession();
  const tabs: TabItem[] = [
    { to: '/settings/models', label: 'AI models' },
    { to: '/settings/general', label: 'General' },
    { to: '/settings/defaults', label: 'Defaults' },
    { to: '/settings/templates', label: 'Templates' },
    { to: '/settings/shortcuts', label: 'Shortcuts' },
    { to: '/settings/data', label: 'Data & privacy' },
    { to: '/settings/account', label: 'Account' },
    { to: '/settings/about', label: 'About' },
  ];
  if (user?.role === 'admin') tabs.push({ to: '/settings/audit', label: 'Audit' });
  return (
    <Page width={1100}>
      <PageHeader eyebrow="System" title="Settings" />
      <div style={{ marginBottom: 24 }}>
        <RouteTabs items={tabs} />
      </div>
      <Routes>
        <Route index element={<Navigate to="models" replace />} />
        <Route path="models" element={<ModelSettings />} />
        <Route path="general" element={<GeneralSettings />} />
        <Route path="defaults" element={<DefaultsSettings />} />
        <Route path="templates" element={<TemplatesSettings />} />
        <Route path="shortcuts" element={<ShortcutsSettings />} />
        <Route path="data" element={<DataSettings />} />
        {/* Usage now lives in Data & privacy; the old address still works. */}
        <Route path="usage" element={<Navigate to="/settings/data" replace />} />
        <Route path="account" element={<AccountSettings />} />
        <Route path="about" element={<AboutSettings />} />
        <Route path="audit" element={<AuditSettings />} />
        <Route path="*" element={<Navigate to="models" replace />} />
      </Routes>
    </Page>
  );
}
