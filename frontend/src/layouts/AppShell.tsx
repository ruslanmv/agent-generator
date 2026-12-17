// The app's frame: navigation, Developer-mode switch and account menu.
// Desktop: a labelled side rail. Phones: a top bar and a bottom tab bar.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { Icon, type IconName } from '@/components/icons/Icon';
import { AgentGeneratorMark } from '@/components/icons/Logo';
import { Toggle } from '@/components/primitives/Toggle';
import { usePrefs } from '@/lib/prefs';
import { userInitials } from '@/lib/format';
import { useSession } from '@/lib/session';
import { tokens } from '@/styles/tokens';

const NAV: { to: string; label: string; icon: IconName }[] = [
  { to: '/create', label: 'Create', icon: 'spark' },
  { to: '/agents', label: 'My Agents', icon: 'agent' },
  { to: '/templates', label: 'Templates', icon: 'book' },
  { to: '/activity', label: 'Activity', icon: 'activity' },
  { to: '/settings', label: 'Settings', icon: 'cog' },
];

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="ag-shell">
      <aside className="ag-rail" aria-label="Main navigation">
        <NavLink to="/" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '0 6px 18px' }}>
          <span style={{ background: '#fff', width: 30, height: 30, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <AgentGeneratorMark size={30} inverse />
          </span>
          <span style={{ fontWeight: 500, fontSize: 14, letterSpacing: '-.01em' }}>Agent Generator</span>
        </NavLink>
        <nav style={{ flex: 1 }}>
          {NAV.map((item) => (
            <NavLink key={item.to} to={item.to} className="ag-rail-link">
              <Icon name={item.icon} size={16} />
              {item.label}
            </NavLink>
          ))}
        </nav>
        <ModeSwitch dark />
        <AccountMenu />
      </aside>

      <div className="ag-main">
        <MobileTopBar />
        <main className="ag-content" id="main">
          {children}
        </main>
      </div>

      <nav className="ag-bottom-nav" aria-label="Main navigation">
        {NAV.map((item) => (
          <NavLink key={item.to} to={item.to} className="ag-bottom-link">
            <Icon name={item.icon} size={18} />
            {item.label === 'My Agents' ? 'Agents' : item.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

function MobileTopBar() {
  return (
    <header className="ag-topbar ag-mobile-topbar">
      <AgentGeneratorMark size={26} />
      <span style={{ fontWeight: 500, fontSize: 14, flex: 1 }}>Agent Generator</span>
      <ModeSwitch />
    </header>
  );
}

function ModeSwitch({ dark = false }: { dark?: boolean }) {
  const { developer, setDeveloper } = usePrefs();
  return (
    <label
      title="Developer mode shows specifications, versions, generated files, event traces and token counts."
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: dark ? '10px 10px' : 0,
        fontSize: 13,
        color: dark ? '#c6c6c6' : tokens.ink3,
        cursor: 'pointer',
      }}
    >
      <Toggle checked={developer} onChange={setDeveloper} label="Developer mode" />
      <span>Developer mode</span>
    </label>
  );
}

function AccountMenu() {
  const { user, session, logout } = useSession();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const local = session?.auth_mode === 'local';
  return (
    <div ref={box} style={{ position: 'relative', borderTop: '1px solid #2a2a2a', paddingTop: 10 }}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          width: '100%',
          background: open ? '#262626' : 'transparent',
          border: 'none',
          color: '#fff',
          padding: 6,
          cursor: 'pointer',
          textAlign: 'left',
        }}
      >
        <span
          style={{
            width: 30,
            height: 30,
            borderRadius: '50%',
            background: '#525252',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontFamily: tokens.mono,
            fontSize: 11,
            flexShrink: 0,
          }}
        >
          {userInitials(user)}
        </span>
        <span style={{ minWidth: 0, flex: 1 }}>
          <span style={{ display: 'block', fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {user?.username ?? 'Account'}
          </span>
          <span style={{ display: 'block', fontSize: 11, color: '#a8a8a8' }}>
            {local ? 'This computer' : user?.email ?? ''}
          </span>
        </span>
      </button>
      {open && (
        <div
          role="menu"
          style={{
            position: 'absolute',
            bottom: 52,
            left: 0,
            right: 0,
            background: '#fff',
            color: tokens.ink,
            border: `1px solid ${tokens.borderStrong}`,
            boxShadow: '0 8px 24px rgba(0,0,0,.2)',
            zIndex: 50,
          }}
        >
          <MenuItem icon="user" label="Account" onClick={() => { setOpen(false); navigate('/settings/account'); }} />
          <MenuItem icon="llm" label="Models" onClick={() => { setOpen(false); navigate('/settings'); }} />
          <MenuItem
            icon="external"
            label="Documentation"
            onClick={() => {
              setOpen(false);
              window.open('https://github.com/ruslanmv/agent-generator#readme', '_blank', 'noopener');
            }}
          />
          {!local && (
            <MenuItem
              icon="arrow-l"
              label="Sign out"
              onClick={() => {
                setOpen(false);
                void logout();
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}

function MenuItem({ icon, label, onClick }: { icon: IconName; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        width: '100%',
        padding: '10px 12px',
        background: 'none',
        border: 'none',
        cursor: 'pointer',
        fontSize: 13,
        color: tokens.ink2,
        textAlign: 'left',
      }}
      onMouseEnter={(e) => (e.currentTarget.style.background = tokens.surface)}
      onMouseLeave={(e) => (e.currentTarget.style.background = 'none')}
    >
      <Icon name={icon} size={14} />
      {label}
    </button>
  );
}
