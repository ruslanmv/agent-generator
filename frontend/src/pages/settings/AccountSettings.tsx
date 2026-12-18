import { useState } from 'react';
import { Link } from 'react-router-dom';
import { platform } from '@/api/endpoints';
import { Button } from '@/components/primitives/Button';
import { ConfirmDialog } from '@/components/ui/Dialog';
import { InlineError, Notice } from '@/components/ui/feedback';
import { KeyValue, Panel } from '@/components/ui/layout';
import { useSession } from '@/lib/session';
import { useAction } from '@/lib/useAsync';

export function AccountSettings() {
  const { session, logout } = useSession();
  const user = session?.user;
  const local = session?.auth_mode === 'local';
  const [confirmDelete, setConfirmDelete] = useState(false);
  const signOut = useAction((everywhere: boolean) => logout(everywhere));

  return (
    <div className="ag-stack" style={{ gap: 20, maxWidth: 760 }}>
      <Panel title="Account">
        <KeyValue
          rows={[
            ['Name', user?.username ?? '—'],
            ['Email', user?.email ?? '—'],
            ['Sign-in', local ? 'Local (single user on this computer)' : user?.provider === 'github' ? 'GitHub' : 'Email and password'],
            ['Role', user?.role ?? '—'],
          ]}
        />
        {local ? (
          <div style={{ marginTop: 14 }}>
            <Notice>This server runs in local mode: one user, no password, reachable only from this computer.</Notice>
          </div>
        ) : (
          <div className="ag-row" style={{ marginTop: 16, flexWrap: 'wrap' }}>
            <Button size="sm" variant="ghost" onClick={() => void signOut.run(false)} disabled={signOut.busy}>Sign out</Button>
            <Button size="sm" variant="ghost" onClick={() => void signOut.run(true)} disabled={signOut.busy}>Sign out on all devices</Button>
          </div>
        )}
        <InlineError error={signOut.error} />
      </Panel>

      <Panel title="Delete account">
        <div className="ag-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div className="ag-small" style={{ maxWidth: 520 }}>
            Deletes your account and everything in it: agents, versions, documents, secrets, model connections, templates, preferences, runs
            and published endpoints. To keep a copy, <Link to="/settings/data" className="ag-link">export your workspace</Link> first.
          </div>
          <Button size="sm" variant="danger" onClick={() => setConfirmDelete(true)}>Delete account</Button>
        </div>
      </Panel>

      {confirmDelete && (
        <ConfirmDialog
          title="Delete your account?"
          confirmLabel="Delete everything"
          danger
          typeToConfirm="delete"
          onClose={() => setConfirmDelete(false)}
          onConfirm={async () => {
            await platform.deleteAccount();
            window.location.assign('/');
          }}
        >
          This cannot be undone. Export your workspace from Data &amp; privacy first if you want to keep a copy.
        </ConfirmDialog>
      )}
    </div>
  );
}
