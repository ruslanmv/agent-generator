// The Studio frame: navigation, project context, search and account.
//
// Desktop: a collapsible sidebar with every destination, and a top bar with breadcrumbs,
// the project switcher, the command palette and the shortcut reference.
// Phones: a top bar and a bottom bar with the four most used destinations plus "More",
// which lists every destination — nothing is hidden on small screens.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Icon, type IconName } from '@/components/icons/Icon';
import { AgentGeneratorMark } from '@/components/icons/Logo';
import { CommandPalette } from '@/components/shell/CommandPalette';
import { ProjectSwitcher } from '@/components/shell/ProjectSwitcher';
import { ShortcutsDialog } from '@/components/shell/ShortcutsList';
import { Segmented } from '@/components/ui/forms';
import { userInitials } from '@/lib/format';
import {
  DESTINATIONS,
  GROUP_LABEL,
  PROJECT_TABS,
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

const GROUPS: Destination['group'][] = ['build', 'operate', 'ship'];
const PHONE_PRIMARY = ['create', 'projects', 'run', 'history'] as const;

export function AppShell({ children }: { children: ReactNode }) {
  const prefs = usePrefs();
  const navigate = useNavigate();
  const location = useLocation();
  const { projectId } = useProjects();
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const [more, setMore] = useState(false);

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

  // Close the phone "More" sheet after navigating.
  useEffect(() => setMore(false), [location.pathname]);

  return (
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
        <MobileTopBar onSearch={() => setPalette(true)} />
        <main className="ag-content" id="main" tabIndex={-1}>
          {children}
        </main>
      </div>
      <BottomNav onMore={() => setMore(true)} />
      {more && <MoreSheet onClose={() => setMore(false)} onSearch={() => { setMore(false); setPalette(true); }} />}
      {palette && <CommandPalette onClose={() => setPalette(false)} onShortcuts={() => setHelp(true)} />}
      {help && <ShortcutsDialog onClose={() => setHelp(false)} sequencesEnabled={prefs.shortcuts} />}
    </div>
  );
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
        {GROUPS.map((group) => (
          <div key={group}>
            <div className="ag-sidebar-section ag-cap">{GROUP_LABEL[group]}</div>
            {DESTINATIONS.filter((d) => d.group === group).map((d) => (
              <NavItem key={d.id} d={d} active={active?.id === d.id} projectId={projectId} collapsed={collapsed} />
            ))}
          </div>
        ))}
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
    <div title="Developer mode shows specifications, ids and hashes, generated files, event traces and token counts. It does not change what you are allowed to do.">
      <Segmented
        label="Interface mode"
        value={developer ? 'developer' : 'simple'}
        onChange={(v) => setDeveloper(v === 'developer')}
        options={[
          { id: 'simple', label: 'Simple' },
          { id: 'developer', label: <><Icon name="code" size={12} /> Developer</> },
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
  data: 'Data & privacy',
  hub: 'MatrixHub',
  mcp: 'MCP servers',
};

function Breadcrumbs() {
  const location = useLocation();
  const { projects } = useProjects();
  const active = useActiveDestination();
  const parts = location.pathname.split('/').filter(Boolean);
  const crumbs: { label: string; to?: string }[] = [];
  if (active) crumbs.push({ label: active.label, to: active.path });
  // A draft planned over MCP is reviewed outside the ten destinations.
  else if (parts[0] === 'review') crumbs.push({ label: 'Review a planned agent' });

  const projectName = (id: string) => projects?.find((p) => p.id === id)?.name ?? 'Project';
  if (active && parts.length >= 2) {
    const id = decodeURIComponent(parts[1]);
    if (active.id === 'projects' || active.scoped) {
      crumbs.push({ label: projectName(id), to: `/projects/${parts[1]}` });
      if (active.id === 'projects' && parts[2]) {
        const tab = PROJECT_TABS.find((t) => t.path === parts[2]);
        crumbs.push({ label: tab?.label ?? parts[2] });
      }
    } else if (active.id === 'history') {
      crumbs.push({ label: `Run ${id.slice(0, 8)}` });
    } else if (active.id === 'settings') {
      crumbs.push({ label: SECTION_LABELS[id] ?? id.charAt(0).toUpperCase() + id.slice(1) });
    } else if (active.id === 'marketplace') {
      crumbs.push({ label: SECTION_LABELS[id] ?? id.charAt(0).toUpperCase() + id.slice(1), to: parts[2] ? `/marketplace/${parts[1]}` : undefined });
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
        return (
          <span key={`${c.label}${i}`} className="ag-row" style={{ gap: 6, minWidth: 0 }}>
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

function MobileTopBar({ onSearch }: { onSearch: () => void }) {
  const active = useActiveDestination();
  return (
    <header className="ag-topbar ag-mobile-topbar">
      <Link to="/" aria-label="Agent Generator home" className="ag-home-link"><AgentGeneratorMark size={26} /></Link>
      <span style={{ fontWeight: 600, fontSize: 15, flex: 1, minWidth: 0 }} className="ag-truncate">
        {active?.label ?? 'Agent Generator'}
      </span>
      {active?.scoped && <ProjectSwitcher compact />}
      <button type="button" className="ag-iconbtn" onClick={onSearch} aria-label="Search and commands">
        <Icon name="search" size={17} />
      </button>
    </header>
  );
}

function BottomNav({ onMore }: { onMore: () => void }) {
  const active = useActiveDestination();
  const { projectId } = useProjects();
  const inPrimary = PHONE_PRIMARY.some((id) => id === active?.id);
  return (
    <nav className="ag-bottom-nav" aria-label="Main navigation">
      {PHONE_PRIMARY.map((id) => {
        const d = destination(id);
        const on = active?.id === id;
        return (
          <Link key={id} to={destinationPath(d, projectId)} className={on ? 'ag-bottom-link active' : 'ag-bottom-link'} aria-current={on ? 'page' : undefined}>
            <Icon name={d.icon} size={19} />
            {d.label}
          </Link>
        );
      })}
      <button type="button" className={!inPrimary && active ? 'ag-bottom-link active' : 'ag-bottom-link'} onClick={onMore} aria-haspopup="dialog">
        <Icon name="more" size={19} />
        More
      </button>
    </nav>
  );
}

function MoreSheet({ onClose, onSearch }: { onClose: () => void; onSearch: () => void }) {
  const { projectId } = useProjects();
  const active = useActiveDestination();
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    sheet.current?.querySelector<HTMLElement>('a, button')?.focus();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      style={{ position: 'fixed', inset: 0, background: 'var(--ag-backdrop)', zIndex: 85, display: 'flex', alignItems: 'flex-end', animation: 'ag-fade 120ms ease-out' }}
    >
      <div
        ref={sheet}
        role="dialog"
        aria-modal="true"
        aria-label="All destinations"
        style={{
          width: '100%',
          background: tokens.panel,
          borderRadius: '20px 20px 0 0',
          padding: '14px 14px calc(18px + env(safe-area-inset-bottom))',
          boxShadow: tokens.shadowLg,
          maxHeight: '85dvh',
          overflow: 'auto',
          animation: 'ag-pop 160ms ease-out',
        }}
      >
        <div style={{ width: 40, height: 4, borderRadius: 2, background: tokens.borderStrong, margin: '0 auto 14px' }} />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
          {DESTINATIONS.map((d) => (
            <Link
              key={d.id}
              to={destinationPath(d, projectId)}
              aria-current={active?.id === d.id ? 'page' : undefined}
              className="ag-card"
              style={{ padding: 12, alignItems: 'center', textAlign: 'center', gap: 6, fontSize: 12, fontWeight: 500, borderColor: active?.id === d.id ? tokens.accent : undefined }}
            >
              <Icon name={d.icon} size={20} stroke={active?.id === d.id ? tokens.accent : tokens.ink3} />
              {d.label}
            </Link>
          ))}
        </div>
        <div className="ag-row" style={{ justifyContent: 'space-between', marginTop: 16, flexWrap: 'wrap', gap: 10 }}>
          <ModeSwitch />
          <div className="ag-row">
            <ThemeButton />
            <button type="button" className="ag-iconbtn" onClick={onSearch} aria-label="Search and commands">
              <Icon name="search" size={16} />
            </button>
          </div>
        </div>
        <div style={{ marginTop: 12, borderTop: `1px solid ${tokens.border}`, paddingTop: 8 }}>
          <AccountMenu collapsed={false} openUp={false} />
        </div>
      </div>
    </div>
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
