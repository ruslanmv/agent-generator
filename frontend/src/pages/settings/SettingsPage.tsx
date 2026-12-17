// App settings: model connections, account, usage and server information.

import { Navigate, Route, Routes } from 'react-router-dom';
import { Page, PageHeader, RouteTabs } from '@/components/ui/layout';
import { AboutSettings } from './AboutSettings';
import { AccountSettings } from './AccountSettings';
import { ModelSettings } from './ModelSettings';
import { UsageSettings } from './UsageSettings';

export function SettingsPage() {
  return (
    <Page>
      <PageHeader title="Settings" />
      <div style={{ marginBottom: 24 }}>
        <RouteTabs
          items={[
            { to: '/settings/models', label: 'Models' },
            { to: '/settings/account', label: 'Account' },
            { to: '/settings/usage', label: 'Usage' },
            { to: '/settings/about', label: 'About' },
          ]}
        />
      </div>
      <Routes>
        <Route index element={<Navigate to="models" replace />} />
        <Route path="models" element={<ModelSettings />} />
        <Route path="account" element={<AccountSettings />} />
        <Route path="usage" element={<UsageSettings />} />
        <Route path="about" element={<AboutSettings />} />
        <Route path="*" element={<Navigate to="models" replace />} />
      </Routes>
    </Page>
  );
}
