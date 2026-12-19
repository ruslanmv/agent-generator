import { Suspense, useEffect, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Link } from 'react-router-dom';
import { ErrorState, Loading } from '@/components/ui/feedback';
import { ProjectPicker } from '@/components/shell/ProjectScope';
import { AppShell } from '@/layouts/AppShell';
import { DeepLinkBridge } from '@/lib/deep-link';
import { lazyPage } from '@/lib/lazy-page';
import { PreferencesProvider, usePreferences } from '@/lib/preferences';
import { ProjectProvider, useProjects } from '@/lib/project-context';
import { useSession } from '@/lib/session';
import { SignInPage } from '@/pages/SignIn';
import { tokens } from '@/styles/tokens';

// Each destination's code is fetched when it is first opened.
const HistoryPage = lazyPage(() => import('@/pages/activity/ActivityPage'), 'HistoryPage');
const RunDetailPage = lazyPage(() => import('@/pages/activity/RunDetailPage'), 'RunDetailPage');
const AgentWorkspace = lazyPage(() => import('@/pages/agent/AgentWorkspace'), 'AgentWorkspace');
const AgentsPage = lazyPage(() => import('@/pages/agents/AgentsPage'), 'AgentsPage');
const CreatePage = lazyPage(() => import('@/pages/create/CreatePage'), 'CreatePage');
const ExportPage = lazyPage(() => import('@/pages/export/ExportPage'), 'ExportPage');
const MarketplacePage = lazyPage(() => import('@/pages/marketplace/MarketplacePage'), 'MarketplacePage');
const PipelinePage = lazyPage(() => import('@/pages/pipeline/PipelinePage'), 'PipelinePage');
const RunPage = lazyPage(() => import('@/pages/run/RunPage'), 'RunPage');
const RuntimePage = lazyPage(() => import('@/pages/runtime/RuntimePage'), 'RuntimePage');
const SettingsPage = lazyPage(() => import('@/pages/settings/SettingsPage'), 'SettingsPage');
const TestLabPage = lazyPage(() => import('@/pages/test/TestLabPage'), 'TestLabPage');
const DraftReviewPage = lazyPage(() => import('@/pages/review/DraftReviewPage'), 'DraftReviewPage');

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
    <ProjectProvider>
      <PreferencesProvider>
      <AppShell>
        <DeepLinkBridge />
        <Suspense fallback={<Loading label="Opening…" />}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/create" element={<CreatePage />} />

          <Route path="/projects" element={<AgentsPage />} />
          <Route path="/projects/:agentId/publish/hf" element={<LegacyPublishHf />} />
          <Route path="/projects/:agentId/*" element={<AgentWorkspace />} />

          <Route path="/pipeline" element={<ProjectPicker section="pipeline" />} />
          <Route path="/pipeline/:agentId/*" element={<PipelinePage />} />
          <Route path="/run" element={<ProjectPicker section="run" note={(p) => (p.runnable ? null : 'Export only — cannot run on this server')} />} />
          <Route path="/run/:agentId/*" element={<RunPage />} />
          <Route path="/test" element={<ProjectPicker section="test" note={(p) => (p.runnable ? null : 'Export only — cannot run on this server')} />} />
          <Route path="/test/:agentId/*" element={<TestLabPage />} />
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/history/:runId" element={<RunDetailPage />} />
          <Route path="/marketplace/*" element={<MarketplacePage />} />
          <Route path="/export" element={<ProjectPicker section="export" />} />
          <Route path="/export/:agentId/*" element={<ExportPage />} />
          <Route path="/runtime" element={<ProjectPicker section="runtime" />} />
          <Route path="/runtime/:agentId/*" element={<RuntimePage />} />
          <Route path="/settings/*" element={<SettingsPage />} />
          <Route path="/review/:draftId" element={<DraftReviewPage />} />

          {/* Addresses from earlier versions. Each keeps its ids, sub-path and query string. */}
          <Route path="/agents" element={<Moved to="/projects" />} />
          <Route path="/agents/:agentId/*" element={<MovedWithId base="/projects" />} />
          <Route path="/generate/*" element={<Moved to="/create" />} />
          <Route path="/activity" element={<Moved to="/history" />} />
          <Route path="/activity/:runId" element={<MovedWithId base="/history" />} />
          <Route path="/templates/*" element={<Moved to="/marketplace" keepRest />} />
          <Route path="/docker" element={<Moved to="/runtime" />} />
          <Route path="/docker/:agentId/*" element={<MovedWithId base="/runtime" />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
        </Suspense>
      </AppShell>
      </PreferencesProvider>
    </ProjectProvider>
  );
}

/**
 * The landing page chosen in Settings → General. "Automatic" (the default): Create while
 * the account has no agents, Projects afterwards. If preferences cannot be loaded, the
 * automatic choice is used.
 */
function Home() {
  const navigate = useNavigate();
  const { projects, error } = useProjects();
  const { status, preferences } = usePreferences();
  const landing = preferences?.ui.landing ?? 'auto';
  useEffect(() => {
    if (status === 'loading') return;
    if (landing === 'projects' || landing === 'create') navigate(`/${landing}`, { replace: true });
    else if (error) navigate('/projects', { replace: true });
    else if (projects) navigate(projects.length ? '/projects' : '/create', { replace: true });
  }, [status, landing, projects, error, navigate]);
  return <Loading />;
}

/** Redirect to a new address, keeping the query string (and the rest of the path if asked). */
function Moved({ to, keepRest = false }: { to: string; keepRest?: boolean }) {
  const location = useLocation();
  const params = useParams();
  const rest = keepRest && params['*'] ? `/${params['*']}` : '';
  return <Navigate to={`${to}${rest}${location.search}${location.hash}`} replace />;
}

/** `/old/:id/rest` → `/new/:id/rest`, keeping the query string. */
function MovedWithId({ base }: { base: string }) {
  const location = useLocation();
  const params = useParams();
  const id = params.agentId ?? params.runId ?? '';
  const rest = params['*'] ? `/${params['*']}` : '';
  return <Navigate to={`${base}/${encodeURIComponent(id)}${rest}${location.search}${location.hash}`} replace />;
}

/** v0.2.0 opened Hugging Face publishing at /projects/:id/publish/hf; it now lives in Export. */
function LegacyPublishHf() {
  const { agentId = '' } = useParams();
  return <Navigate to={`/export/${encodeURIComponent(agentId)}?target=huggingface`} replace />;
}

function NotFound() {
  return (
    <div className="ag-page" style={{ maxWidth: 640 }}>
      <h1 className="ag-h2">Page not found</h1>
      <p className="ag-body">This address does not match any page.</p>
      <Link to="/projects" className="ag-btn ag-btn-solid">Go to My agents</Link>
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
