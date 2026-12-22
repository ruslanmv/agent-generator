// Phone navigation: one modal drawer from the left, opened from the top bar's menu button.
// It lists every destination (see NAV_* in lib/navigation), the user's recent agents
// (real projects only; hidden when there are none), the developer tools, and Settings,
// appearance and the account at the bottom.
//
// Behaviour: focus moves to the close button and stays inside while open; Escape, the close
// button, a tap on the dimmed page, choosing an item or a swipe to the left close it, and
// focus returns to the menu button. The page behind does not scroll. Reduced motion turns
// the slide off (global rule).

import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Icon } from '@/components/icons/Icon';
import { AgentGeneratorMark } from '@/components/icons/Logo';
import { Toggle } from '@/components/primitives/Toggle';
import { Segmented } from '@/components/ui/forms';
import { userInitials } from '@/lib/format';
import {
  agentHome,
  ADVANCED_NAV_LABEL,
  MODE_HINT,
  NAV_ADVANCED,
  NAV_FOOTER,
  NAV_PRIMARY,
  advancedNavOpen,
  destination,
  destinationFor,
  destinationPath,
  projectInPath,
  recentProjects,
  type DestinationId,
} from '@/lib/navigation';
import { usePrefs, type ThemePref } from '@/lib/prefs';
import { useProjects } from '@/lib/project-context';
import { useSession } from '@/lib/session';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
/** How far (px) a leftward swipe must travel to close the drawer. */
const SWIPE_CLOSE = 64;

export function MobileDrawer({
  open,
  onClose,
  onSearch,
  trigger,
}: {
  open: boolean;
  onClose: () => void;
  onSearch: () => void;
  trigger: RefObject<HTMLButtonElement>;
}) {
  const location = useLocation();
  const { projectId, projects } = useProjects();
  const prefs = usePrefs();
  const { user, session, logout } = useSession();
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const active = location.pathname === '/' ? null : destinationFor(location.pathname);
  const advancedOpen = advancedNavOpen(prefs.advancedNavChoice, prefs.developer);
  const currentProject = projectInPath(location.pathname);
  const recent = recentProjects(projects, 5);
  const local = session?.auth_mode === 'local';

  // Focus: into the drawer when it opens, back to the menu button when it closes.
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      const frame = requestAnimationFrame(() => closeButton.current?.focus());
      return () => cancelAnimationFrame(frame);
    }
    if (wasOpen.current) {
      wasOpen.current = false;
      const focused = document.activeElement;
      if (!focused || focused === document.body || panel.current?.contains(focused)) trigger.current?.focus();
    }
    return undefined;
  }, [open, trigger]);

  // Escape closes; Tab stays inside the drawer.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !panel.current) return;
      const items = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !panel.current.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // The page behind stays put while the drawer is open.
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    root.dataset.drawerOpen = 'true';
    return () => {
      delete root.dataset.drawerOpen;
    };
  }, [open]);

  // Swipe left to close. Only horizontal drags count, so scrolling the list still works.
  const drag = useRef<{ id: number; x: number; y: number; dx: number; horizontal: boolean | null } | null>(null);
  const onPointerDown = (event: ReactPointerEvent) => {
    if (event.pointerType === 'mouse') return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, horizontal: null };
  };
  const onPointerMove = (event: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId || !panel.current) return;
    const dx = event.clientX - d.x;
    const dy = event.clientY - d.y;
    if (d.horizontal === null && Math.hypot(dx, dy) > 10) d.horizontal = Math.abs(dx) > Math.abs(dy) * 1.2;
    if (!d.horizontal) return;
    d.dx = Math.min(0, dx);
    panel.current.style.transition = 'none';
    panel.current.style.transform = `translateX(${d.dx}px)`;
  };
  const endDrag = (event: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    if (panel.current) {
      panel.current.style.transition = '';
      panel.current.style.transform = '';
    }
    if (d.horizontal && d.dx < -SWIPE_CLOSE) onClose();
  };

  const item = (id: DestinationId) => {
    const d = destination(id);
    const on = active?.id === id;
    return (
      <Link
        key={id}
        to={destinationPath(d, projectId)}
        className="ag-drawer-item"
        aria-current={on ? 'page' : undefined}
        onClick={onClose}
      >
        <Icon name={d.icon} size={18} />
        <span className="ag-truncate">{d.label}</span>
      </Link>
    );
  };

  return (
    <>
      <div className="ag-drawer-backdrop" data-open={open} onClick={onClose} aria-hidden="true" />
      <div
        ref={panel}
        id="ag-drawer"
        className="ag-drawer"
        data-open={open}
        role="dialog"
        aria-modal="true"
        aria-label="Navigation"
        aria-hidden={open ? undefined : true}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <div className="ag-drawer-head">
          <Link to="/" className="ag-drawer-brand" onClick={onClose}>
            <AgentGeneratorMark size={28} />
            <span>Agent Generator</span>
          </Link>
          <button ref={closeButton} type="button" className="ag-iconbtn ag-drawer-close" aria-label="Close navigation" onClick={onClose}>
            <Icon name="x" size={18} />
          </button>
        </div>

        <div className="ag-drawer-body">
          <nav aria-label="Main navigation" className="ag-drawer-group">
            <Link to="/create" className="ag-drawer-item ag-drawer-new" aria-current={active?.id === 'create' ? 'page' : undefined} onClick={onClose}>
              <Icon name="plus" size={18} />
              <span>{destination('create').label}</span>
            </Link>
            <button
              type="button"
              className="ag-drawer-item"
              onClick={() => {
                onClose();
                onSearch();
              }}
            >
              <Icon name="search" size={18} />
              <span>Search</span>
            </button>
            {NAV_PRIMARY.filter((id) => id !== 'create').map(item)}
          </nav>

          {recent.length > 0 && (
            <section className="ag-drawer-group" aria-labelledby="ag-drawer-recent">
              <h2 id="ag-drawer-recent" className="ag-drawer-heading">Recent agents</h2>
              {recent.map((p) => {
                const on = currentProject === p.id;
                return (
                  <Link
                    key={p.id}
                    to={agentHome(p)}
                    className="ag-drawer-item ag-drawer-recent"
                    aria-current={on ? 'true' : undefined}
                    onClick={onClose}
                  >
                    <span className="ag-truncate">{p.name}</span>
                  </Link>
                );
              })}
            </section>
          )}

          <section className="ag-drawer-group" aria-labelledby="ag-drawer-dev">
            <h2 id="ag-drawer-dev" className="ag-drawer-heading" style={{ padding: 0 }}>
              <button
                type="button"
                className="ag-drawer-toggle"
                aria-expanded={advancedOpen}
                aria-controls="ag-drawer-advanced"
                onClick={() => prefs.setAdvancedNavChoice(!advancedOpen)}
              >
                <span className="ag-grow">{ADVANCED_NAV_LABEL}</span>
                <Icon name="chev-d" size={14} style={{ transform: advancedOpen ? undefined : 'rotate(-90deg)', transition: 'transform .15s' }} />
              </button>
            </h2>
            <div id="ag-drawer-advanced">{NAV_ADVANCED.filter((id) => advancedOpen || id === active?.id).map(item)}</div>
            <div className="ag-drawer-item ag-drawer-static" title={MODE_HINT}>
              <Icon name="code" size={18} />
              <label htmlFor="ag-drawer-developer" className="ag-grow">Advanced mode</label>
              <Toggle id="ag-drawer-developer" checked={prefs.developer} onChange={prefs.setDeveloper} label="Advanced mode" />
            </div>
          </section>

          <div className="ag-drawer-foot">
            {NAV_FOOTER.map(item)}
            <div className="ag-drawer-appearance">
              <span id="ag-drawer-theme" className="ag-drawer-heading" style={{ padding: 0 }}>Appearance</span>
              <Segmented<ThemePref>
                label="Theme"
                value={prefs.theme}
                onChange={prefs.setTheme}
                options={[
                  { id: 'light', label: <><Icon name="sun" size={14} /> Light</> },
                  { id: 'dark', label: <><Icon name="moon" size={14} /> Dark</> },
                  { id: 'system', label: <><Icon name="monitor" size={14} /> System</> },
                ]}
              />
            </div>
            <Link to="/settings/account" className="ag-drawer-profile" onClick={onClose} aria-label={`Account: ${user?.username ?? 'Account'}`}>
              <span className="ag-drawer-avatar" aria-hidden="true">{userInitials(user)}</span>
              <span className="ag-grow">
                <span className="ag-truncate ag-drawer-profile-name">{user?.username ?? 'Account'}</span>
                <span className="ag-truncate ag-drawer-profile-sub">{local ? 'This computer' : user?.email ?? 'Signed in'}</span>
              </span>
            </Link>
            {!local && (
              <button
                type="button"
                className="ag-drawer-item"
                onClick={() => {
                  onClose();
                  void logout();
                }}
              >
                <Icon name="arrow-l" size={18} />
                <span>Sign out</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
