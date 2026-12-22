// The Studio frame: navigation, project context, search and account.
//
// Desktop: a collapsible sidebar with every destination, and a top bar with breadcrumbs,
// the project switcher, the command palette and the shortcut reference.
// Phones: a top bar (menu button, title, one contextual action) and a drawer from the left
// that lists every destination — nothing is hidden on small screens, and nothing takes
// space at the bottom of the screen.

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Icon, type IconName } from '@/components/icons/Icon';
import { AgentGeneratorMark } from '@/components/icons/Logo';
import { CommandPalette } from '@/components/shell/CommandPalette';
import { MobileDrawer } from '@/components/shell/MobileDrawer';
import { MobileHeaderProvider } from '@/components/shell/MobileHeader';
import { useMobileHeaderTarget } from '@/components/shell/mobile-header-context';
import { ProjectSwitcher } from '@/components/shell/ProjectSwitcher';
import { ShortcutsDialog } from '@/components/shell/ShortcutsList';
import { Segmented } from '@/components/ui/forms';
import { userInitials } from '@/lib/format';
import {
  ADVANCED_NAV_LABEL,
  DESTINATIONS,
  MODE_HINT,
  NAV_ADVANCED,
  NAV_PRIMARY,
  PROJECT_TABS,
  advancedNavOpen,
  destination,
  destinationFor,
  destinationPath,
  type Destination,
} from '@/lib/navigation';
import { usePrefs } from '@/lib/prefs';
import { useProjects } from '@/lib/project-context';
import { useSession } from '@/lib/session';
import { displayKey, useGlobalShortcuts } from '@/lib/shortcuts';
import { tokens } from '@/styles/tokens';

const PHONE = '(max-width: 767px)';

export function AppShell({ children }: { children: ReactNode }) {
  const prefs = usePrefs();
  const navigate = useNavigate();
  const location = useLocation();
  const { projectId } = useProjects();
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeDrawer = useCallback(() => setDrawer(false), []);

  useGlobalShortcuts({
    palette: () => setPalette((open) => !open),
    sidebar: () => prefs.setSidebarCollapsed(!prefs.sidebarCollapsed),
    developer: () => prefs.setDeveloper(!prefs.developer),
    help: () => setHelp(true),
    sequences: prefs.shortcuts,
    go: (key) => {
      const d = DESTINATIONS.find((x) => x.key === key);
      if (!d) return false;
      navigate(destinationPath(d, projectId));
      return true;
    },
  });

  // Close the drawer after navigating, and when the screen grows past the phone layout.
  useEffect(() => setDrawer(false), [location.pathname, location.search]);
  useEffect(() => {
    const phone = window.matchMedia(PHONE);
    const onChange = () => !phone.matches && setDrawer(false);
    phone.addEventListener('change', onChange);
    return () => phone.removeEventListener('change', onChange);
  }, []);
  useVisualViewportHeight();

  return (
    <MobileHeaderProvider>
    <div className="ag-shell">
      <a href="#main" className="ag-skip-link">Skip to content</a>
      <Sidebar />
      <div className="ag-main">
        <header className="ag-topbar ag-desktop-topbar">
          <Breadcrumbs />
          <div style={{ flex: 1 }} />
          <ProjectSwitcher />
          <button type="button" className="ag-searchbtn" onClick={() => setPalette(true)} aria-label="Search and commands">
            <Icon name="search" size={14} />
            <span className="ag-searchbtn-label ag-grow" style={{ textAlign: 'left' }}>Search or jump to…</span>
            <span className="ag-row" style={{ gap: 3 }}>
              <kbd>{displayKey('Mod')}</kbd>
              <kbd>K</kbd>
            </span>
          </button>
          <ThemeButton />
          <button type="button" className="ag-iconbtn" onClick={() => setHelp(true)} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)">
            <Icon name="keyboard" size={16} />
          </button>
        </header>
        <MobileTopBar menuOpen={drawer} onMenu={() => setDrawer(true)} menuButton={menuButton} />
        <main className="ag-content" id="main" tabIndex={-1}>
          {children}
        </main>
      </div>
      <MobileDrawer open={drawer} onClose={closeDrawer} onSearch={() => setPalette(true)} trigger={menuButton} />
      {palette && <CommandPalette onClose={() => setPalette(false)} onShortcuts={() => setHelp(true)} />}
      {help && <ShortcutsDialog onClose={() => setHelp(false)} sequencesEnabled={prefs.shortcuts} />}
    </div>
    </MobileHeaderProvider>
  );
}

/**
 * Phones: keep the frame the height of what is visible. When the on-screen keyboard opens,
 * browsers that shrink only the visual viewport (iOS Safari) would otherwise leave the
 * message box behind the keyboard. Writes --ag-vvh on <html>; CSS falls back to 100dvh.
 */
function useVisualViewportHeight() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const phone = window.matchMedia(PHONE);
    const update = () => {
      if (phone.matches) root.style.setProperty('--ag-vvh', `${Math.round(vv.height)}px`);
      else root.style.removeProperty('--ag-vvh');
    };
    update();
    vv.addEventListener('resize', update);
    phone.addEventListener('change', update);
    return () => {
      vv.removeEventListener('resize', update);
      phone.removeEventListener('change', update);
      root.style.removeProperty('--ag-vvh');
    };
  }, []);
}

function useActiveDestination(): Destination | null {
  const location = useLocation();
  return location.pathname === '/' ? null : destinationFor(location.pathname);
}

function Sidebar() {
  const prefs = usePrefs();
  const active = useActiveDestination();
  const { projectId } = useProjects();
  const collapsed = prefs.sidebarCollapsed;
  return (
    <aside className="ag-sidebar" data-collapsed={collapsed} aria-label="Main navigation">
      <div className="ag-sidebar-brand">
        <Link to="/" className="ag-row" style={{ gap: 10, minWidth: 0, flex: 1 }} aria-label="Agent Generator home">
          <AgentGeneratorMark size={28} />
          <span className="ag-sidebar-label ag-truncate" style={{ fontWeight: 650, fontSize: 15, letterSpacing: '-.02em' }}>Agent Generator</span>
        </Link>
        <button
          type="button"
          className="ag-iconbtn ag-sidebar-hide"
          onClick={() => prefs.setSidebarCollapsed(true)}
          aria-label="Collapse the sidebar"
          title={`Collapse (${displayKey('Mod')} B)`}
        >
          <Icon name="sidebar" size={15} />
        </button>
      </div>
      {collapsed && (
        <button
          type="button"
          className="ag-iconbtn"
          onClick={() => prefs.setSidebarCollapsed(false)}
          aria-label="Expand the sidebar"
          title={`Expand (${displayKey('Mod')} B)`}
          style={{ alignSelf: 'center', marginBottom: 6 }}
        >
          <Icon name="sidebar" size={15} />
        </button>
      )}
      <nav style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden' }}>
        {NAV_PRIMARY.map((id) => (
          <NavItem key={id} d={destination(id)} active={active?.id === id} projectId={projectId} collapsed={collapsed} />
        ))}
        <AdvancedNav active={active} projectId={projectId} collapsed={collapsed} />
      </nav>
      <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <NavItem d={destination('settings')} active={active?.id === 'settings'} projectId={projectId} collapsed={collapsed} />
        <div className="ag-sidebar-hide" style={{ padding: '4px 2px' }}>
          <ModeSwitch />
        </div>
        <AccountMenu collapsed={collapsed} />
      </div>
    </aside>
  );
}

/**
 * The advanced tools (Run, Pipeline, Test Lab, Export, Runtime): a group the user opens or
 * closes, remembered; by default open in Advanced mode and closed in Simple mode. Closed,
 * it still shows the page you are on. The icon rail always shows every tool.
 */
function AdvancedNav({ active, projectId, collapsed }: { active: Destination | null; projectId: string | null; collapsed: boolean }) {
  const prefs = usePrefs();
  const open = advancedNavOpen(prefs.advancedNavChoice, prefs.developer);
  const shown = collapsed || open ? NAV_ADVANCED : NAV_ADVANCED.filter((id) => id === active?.id);
  return (
    <div className="ag-nav-advanced">
      {collapsed ? (
        <div className="ag-sidebar-sep" role="separator" />
      ) : (
        <button
          type="button"
          className="ag-sidebar-section ag-sidebar-toggle"
          aria-expanded={open}
          aria-controls="ag-nav-advanced"
          onClick={() => prefs.setAdvancedNavChoice(!open)}
        >
          <span className="ag-cap">{ADVANCED_NAV_LABEL}</span>
          <Icon name="chev-d" size={12} style={{ transform: open ? undefined : 'rotate(-90deg)', transition: 'transform .15s' }} />
        </button>
      )}
      <div id="ag-nav-advanced">
        {shown.map((id) => (
          <NavItem key={id} d={destination(id)} active={active?.id === id} projectId={projectId} collapsed={collapsed} />
        ))}
      </div>
    </div>
  );
}

function NavItem({ d, active, projectId, collapsed }: { d: Destination; active: boolean; projectId: string | null; collapsed: boolean }) {
  return (
    <Link
      to={destinationPath(d, projectId)}
      className={active ? 'ag-nav-link active' : 'ag-nav-link'}
      aria-current={active ? 'page' : undefined}
      title={collapsed ? d.label : d.description}
    >
      <Icon name={d.icon} size={16} />
      <span className="ag-sidebar-label">{d.label}</span>
      {!collapsed && (
        <span className="ag-nav-kbd ag-row" style={{ gap: 2 }} aria-hidden="true">
          <kbd>G</kbd>
          <kbd>{d.key.toUpperCase()}</kbd>
        </span>
      )}
    </Link>
  );
}

function ModeSwitch() {
  const { developer, setDeveloper } = usePrefs();
  return (
    <div title={MODE_HINT}>
      <Segmented
        label="Interface mode"
        value={developer ? 'developer' : 'simple'}
        onChange={(v) => setDeveloper(v === 'developer')}
        options={[
          { id: 'simple', label: 'Simple' },
          { id: 'developer', label: <><Icon name="code" size={12} /> Advanced</> },
        ]}
      />
    </div>
  );
}

function ThemeButton() {
  const { resolvedTheme, setTheme } = usePrefs();
  const dark = resolvedTheme === 'dark';
  return (
    <button
      type="button"
      className="ag-iconbtn"
      onClick={() => setTheme(dark ? 'light' : 'dark')}
      aria-label={dark ? 'Use light theme' : 'Use dark theme'}
      title={dark ? 'Light theme' : 'Dark theme'}
    >
      <Icon name={dark ? 'sun' : 'moon'} size={16} />
    </button>
  );
}

/** Display names for settings and marketplace sections whose path is not their name. */
const SECTION_LABELS: Record<string, string> = {
  models: 'AI models',
  data: 'Data & privacy',
  hub: 'MatrixHub',
  mcp: 'MCP servers',
};

function Breadcrumbs() {
  const location = useLocation();
  const { projects } = useProjects();
  const active = useActiveDestination();
  const parts = location.pathname.split('/').filter(Boolean);
  const crumbs: { label: string; to?: string; project?: boolean }[] = [];
  if (active) crumbs.push({ label: active.label, to: active.path });
  // A draft planned over MCP is reviewed outside the ten destinations.
  else if (parts[0] === 'review') crumbs.push({ label: 'Review a planned agent' });

  const projectName = (id: string) => projects?.find((p) => p.id === id)?.name ?? 'Project';
  if (active && parts.length >= 2) {
    const id = decodeURIComponent(parts[1]);
    if (active.id === 'projects' || active.scoped) {
      crumbs.push({ label: projectName(id), to: `/projects/${parts[1]}`, project: true });
      if (active.id === 'projects' && parts[2]) {
        const tab = PROJECT_TABS.find((t) => t.path === parts[2]);
        crumbs.push({ label: tab?.label ?? parts[2] });
      }
    } else if (active.id === 'history') {
      crumbs.push({ label: `Run ${id.slice(0, 8)}` });
    } else if (active.id === 'settings') {
      crumbs.push({ label: SECTION_LABELS[id] ?? id.charAt(0).toUpperCase() + id.slice(1) });
    } else if (active.id === 'marketplace') {
      const label = SECTION_LABELS[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
      // The Templates tab has the destination's own name: one "Templates" crumb is enough.
      if (label !== active.label) crumbs.push({ label, to: parts[2] ? `/marketplace/${parts[1]}` : undefined });
      if (parts[2]) crumbs.push({ label: 'Details' });
    }
  }
  return (
    <nav aria-label="Breadcrumb" className="ag-crumbs" style={{ minWidth: 0 }}>
      <Link to="/" aria-label="Home" className="ag-row" style={{ color: tokens.muted }}>
        <Icon name="home" size={14} />
      </Link>
      {crumbs.map((c, i) => {
        const last = i === crumbs.length - 1;
        // Short crumbs (Run, Chat, Test Lab) keep their width; long ones (an agent's name) truncate.
        // The agent's crumb hides on narrower screens: the project switcher beside it shows the agent.
        return (
          <span key={`${c.label}${i}`} className={c.project ? 'ag-row ag-crumb-project' : 'ag-row'} style={{ gap: 6, minWidth: 0, flexShrink: c.label.length <= 12 ? 0 : 1 }}>
            <Icon name="chev-r" size={11} stroke={tokens.faint} />
            {last || !c.to ? (
              <span aria-current={last ? 'page' : undefined} className="ag-truncate" style={{ maxWidth: 260 }}>{c.label}</span>
            ) : (
              <Link to={c.to} className="ag-truncate" style={{ maxWidth: 220 }}>{c.label}</Link>
            )}
          </span>
        );
      })}
    </nav>
  );
}

function MobileTopBar({
  menuOpen,
  onMenu,
  menuButton,
}: {
  menuOpen: boolean;
  onMenu: () => void;
  menuButton: RefObject<HTMLButtonElement>;
}) {
  const location = useLocation();
  const active = useActiveDestination();
  const title = useMobileHeaderTarget('title');
  const action = useMobileHeaderTarget('action');
  return (
    <header className="ag-mobile-topbar">
      <button
        ref={menuButton}
        type="button"
        className="ag-iconbtn ag-mobile-menu"
        aria-label="Open navigation"
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
        aria-controls="ag-drawer"
        onClick={onMenu}
      >
        <Icon name="menu" size={20} />
      </button>
      <div className="ag-mobile-title" ref={title.ref}>
        {!title.claimed &&
          (active?.scoped ? (
            <ProjectSwitcher heading={active.label} />
          ) : (
            <span className="ag-truncate ag-mobile-title-text">{active?.label ?? 'Agent Generator'}</span>
          ))}
      </div>
      <div className="ag-mobile-action" ref={action.ref}>
        {!action.claimed && location.pathname !== '/create' && (
          <Link to="/create" className="ag-iconbtn" aria-label="New agent" title="New agent">
            <Icon name="plus" size={20} />
          </Link>
        )}
      </div>
    </header>
  );
}

function AccountMenu({ collapsed, openUp = true }: { collapsed: boolean; openUp?: boolean }) {
  const { user, session, logout } = useSession();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const local = session?.auth_mode === 'local';
  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };
  const items: { icon: IconName; label: string; run: () => void }[] = [
    { icon: 'user', label: 'Account', run: () => go('/settings/account') },
    { icon: 'llm', label: 'Model connections', run: () => go('/settings/models') },
    { icon: 'monitor', label: 'Appearance', run: () => go('/settings/general') },
    {
      icon: 'external',
      label: 'Documentation',
      run: () => {
        setOpen(false);
        window.open('https://github.com/ruslanmv/agent-generator#readme', '_blank', 'noopener');
      },
    },
  ];
  if (!local) {
    items.push({
      icon: 'arrow-l',
      label: 'Sign out',
      run: () => {
        setOpen(false);
        void logout();
      },
    });
  }

  return (
    <div ref={box} style={{ position: 'relative' }}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account: ${user?.username ?? 'Account'}`}
        onClick={() => setOpen(!open)}
        className="ag-menu-item"
        style={{ padding: 6, justifyContent: collapsed ? 'center' : 'flex-start', background: open ? tokens.surface : undefined }}
      >
        <span
          aria-hidden="true"
          style={{
            width: 30,
            height: 30,
            borderRadius: '50%',
            background: tokens.accentHi,
            color: tokens.accentDim,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 11,
            fontWeight: 600,
            flexShrink: 0,
          }}
        >
          {userInitials(user)}
        </span>
        {!collapsed && (
          <span style={{ minWidth: 0, flex: 1 }}>
            <span className="ag-truncate" style={{ display: 'block', fontSize: 13, fontWeight: 500, color: tokens.ink }}>
              {user?.username ?? 'Account'}
            </span>
            <span className="ag-truncate" style={{ display: 'block', fontSize: 11, color: tokens.muted }}>
              {local ? 'This computer' : user?.email ?? ''}
            </span>
          </span>
        )}
      </button>
      {open && (
        <div role="menu" className="ag-menu" style={openUp ? { bottom: 46, left: 0, minWidth: 220 } : { top: 46, left: 0, right: 0 }}>
          {items.map((item) => (
            <button key={item.label} type="button" role="menuitem" className="ag-menu-item" onClick={item.run}>
              <Icon name={item.icon} size={14} />
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
