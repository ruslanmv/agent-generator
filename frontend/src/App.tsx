import { useEffect, type ReactNode } from 'react';
import { Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import { Button } from '@/components/primitives/Button';
import { ErrorState, Loading } from '@/components/ui/feedback';
import { AppShell } from '@/layouts/AppShell';
import { DeepLinkBridge } from '@/lib/deep-link';
import { useSession } from '@/lib/session';
import { ActivityPage } from '@/pages/activity/ActivityPage';
import { RunDetailPage } from '@/pages/activity/RunDetailPage';
import { AgentWorkspace } from '@/pages/agent/AgentWorkspace';
import { AgentsPage } from '@/pages/agents/AgentsPage';
import { CreatePage } from '@/pages/create/CreatePage';
import { SettingsPage } from '@/pages/settings/SettingsPage';
import { SignInPage } from '@/pages/SignIn';
import { TemplatesPage } from '@/pages/templates/TemplatesPage';
import { tokens } from '@/styles/tokens';

export default function App() {
  const { status, error, session, reload } = useSession();

  if (status === 'loading') {
    return (
      <FullScreen>
        <Loading label="Connecting to the server…" />
      </FullScreen>
    );
  }
  if (status === 'offline') {
    return (
      <FullScreen>
        <div style={{ maxWidth: 520, width: '100%' }}>
          <ErrorState title="Can't reach the Agent Generator server" error={error} onRetry={() => void reload()} />
        </div>
      </FullScreen>
    );
  }
  if (!session?.authenticated) return <SignInPage />;

  return (
    <AppShell>
      <DeepLinkBridge />
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/create" element={<CreatePage />} />
        <Route path="/agents" element={<AgentsPage />} />
        <Route path="/agents/:agentId/*" element={<AgentWorkspace />} />
        <Route path="/templates" element={<TemplatesPage />} />
        <Route path="/activity" element={<ActivityPage />} />
        <Route path="/activity/:runId" element={<RunDetailPage />} />
        <Route path="/settings/*" element={<SettingsPage />} />
        {/* Paths from earlier versions, so old bookmarks and deep links still land somewhere useful. */}
        <Route path="/generate" element={<Navigate to="/create" replace />} />
        <Route path="/projects" element={<Navigate to="/agents" replace />} />
        <Route path="/projects/:agentId/*" element={<LegacyAgent />} />
        <Route path="/history" element={<Navigate to="/activity" replace />} />
        <Route path="/marketplace" element={<Navigate to="/templates" replace />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </AppShell>
  );
}

/** First visit goes to Create; afterwards, to My Agents. */
function Home() {
  const navigate = useNavigate();
  useEffect(() => {
    let active = true;
    agents
      .list()
      .then((list) => active && navigate(list.length ? '/agents' : '/create', { replace: true }))
      .catch(() => active && navigate('/agents', { replace: true }));
    return () => {
      active = false;
    };
  }, [navigate]);
  return <Loading />;
}

function LegacyAgent() {
  const { agentId } = useParams();
  return <Navigate to={`/agents/${agentId ?? ''}`} replace />;
}

function NotFound() {
  const navigate = useNavigate();
  return (
    <div className="ag-page" style={{ maxWidth: 640 }}>
      <h1 className="ag-h2">Page not found</h1>
      <p className="ag-body">This address does not match any page.</p>
      <Button onClick={() => navigate('/agents')}>Go to My Agents</Button>
    </div>
  );
}

function FullScreen({ children }: { children: ReactNode }) {
  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, background: tokens.bg }}>
      {children}
    </div>
  );
}
