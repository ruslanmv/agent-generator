// Searchable command palette (Ctrl/⌘ K): pages, projects and actions in one list.
// Arrow keys move, Enter runs, Escape closes. It lists only real destinations and the
// user's own projects as returned by the server.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon, type IconName } from '@/components/icons/Icon';
import { agentHome, DESTINATIONS, destinationPath } from '@/lib/navigation';
import { usePrefs } from '@/lib/prefs';
import { useProjects } from '@/lib/project-context';
import { useSession } from '@/lib/session';
import { displayKey } from '@/lib/shortcuts';
import { tokens } from '@/styles/tokens';

interface Command {
  id: string;
  group: 'Go to' | 'My agents' | 'Actions' | 'Settings';
  label: string;
  hint?: string;
  icon: IconName;
  keys?: string[];
  run: () => void;
}

/** Subsequence match: every query character appears in order. Lower score is better. */
function score(query: string, text: string): number | null {
  if (!query) return 0;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const direct = t.indexOf(q);
  if (direct >= 0) return direct;
  let pos = -1;
  let gaps = 0;
  for (const ch of q) {
    const next = t.indexOf(ch, pos + 1);
    if (next < 0) return null;
    gaps += next - pos - 1;
    pos = next;
  }
  return 100 + gaps;
}

export function CommandPalette({ onClose, onShortcuts }: { onClose: () => void; onShortcuts: () => void }) {
  const navigate = useNavigate();
  const prefs = usePrefs();
  const { projects, projectId, setProjectId } = useProjects();
  const { session, logout } = useSession();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => previous?.focus?.();
  }, []);

  const commands = useMemo<Command[]>(() => {
    const go = (to: string) => () => {
      onClose();
      navigate(to);
    };
    const out: Command[] = DESTINATIONS.map((d) => ({
      id: `go-${d.id}`,
      group: 'Go to',
      label: d.label,
      hint: d.description,
      icon: d.icon,
      keys: ['G', d.key.toUpperCase()],
      run: go(destinationPath(d, projectId)),
    }));
    for (const p of projects ?? []) {
      out.push({
        id: `project-${p.id}`,
        group: 'My agents',
        label: p.name,
        hint: `${p.framework}${p.version ? ` · v${p.version}` : ''}${p.runnable ? '' : ' · export only'}`,
        icon: 'agent',
        run: () => {
          setProjectId(p.id);
          onClose();
          navigate(agentHome(p));
        },
      });
    }
    out.push(
      { id: 'new', group: 'Actions', label: 'New agent', hint: 'Describe a job and design an agent', icon: 'plus', run: go('/create') },
      {
        id: 'mode',
        group: 'Actions',
        label: prefs.developer ? 'Switch to Simple mode' : 'Switch to Advanced mode',
        hint: 'Advanced mode shows every tool up front, plus specifications, ids, files and traces',
        icon: 'code',
        keys: ['Mod', '.'],
        run: () => {
          prefs.setDeveloper(!prefs.developer);
          onClose();
        },
      },
      {
        id: 'theme',
        group: 'Actions',
        label: prefs.resolvedTheme === 'dark' ? 'Use light theme' : 'Use dark theme',
        icon: prefs.resolvedTheme === 'dark' ? 'sun' : 'moon',
        run: () => {
          prefs.setTheme(prefs.resolvedTheme === 'dark' ? 'light' : 'dark');
          onClose();
        },
      },
      {
        id: 'density',
        group: 'Actions',
        label: prefs.density === 'compact' ? 'Use comfortable density' : 'Use compact density',
        icon: 'list',
        run: () => {
          prefs.setDensity(prefs.density === 'compact' ? 'comfortable' : 'compact');
          onClose();
        },
      },
      {
        id: 'sidebar',
        group: 'Actions',
        label: prefs.sidebarCollapsed ? 'Expand the sidebar' : 'Collapse the sidebar',
        icon: 'sidebar',
        keys: ['Mod', 'B'],
        run: () => {
          prefs.setSidebarCollapsed(!prefs.sidebarCollapsed);
          onClose();
        },
      },
      {
        id: 'shortcuts',
        group: 'Actions',
        label: 'Keyboard shortcuts',
        icon: 'keyboard',
        keys: ['?'],
        run: () => {
          onClose();
          onShortcuts();
        },
      },
      { id: 's-models', group: 'Settings', label: 'AI model settings', hint: 'Model connections: OllaBridge pairing and providers', icon: 'llm', run: go('/settings/models') },
      { id: 's-general', group: 'Settings', label: 'Appearance and general', icon: 'monitor', run: go('/settings/general') },
      { id: 's-account', group: 'Settings', label: 'Account', icon: 'user', run: go('/settings/account') },
      { id: 's-usage', group: 'Settings', label: 'Usage and limits', icon: 'activity', run: go('/settings/usage') },
      { id: 's-about', group: 'Settings', label: 'About this server', icon: 'info', run: go('/settings/about') },
    );
    if (session?.auth_mode !== 'local') {
      out.push({
        id: 'signout',
        group: 'Actions',
        label: 'Sign out',
        icon: 'arrow-l',
        run: () => {
          onClose();
          void logout();
        },
      });
    }
    return out;
  }, [navigate, onClose, onShortcuts, prefs, projects, projectId, setProjectId, session, logout]);

  const results = useMemo(() => {
    const scored = commands
      .map((c) => ({ c, s: score(query.trim(), `${c.label} ${c.hint ?? ''}`) }))
      .filter((x): x is { c: Command; s: number } => x.s !== null);
    if (query.trim()) scored.sort((a, b) => a.s - b.s);
    return scored.map((x) => x.c).slice(0, 60);
  }, [commands, query]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(results.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      results[active]?.run();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  let lastGroup = '';
  return (
    <div className="ag-palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ag-palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="ag-row" style={{ paddingLeft: 16 }}>
          <Icon name="search" size={16} stroke={tokens.muted} />
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search pages, projects and actions…"
            role="combobox"
            aria-expanded="true"
            aria-controls="ag-palette-list"
            aria-activedescendant={results[active] ? `ag-cmd-${results[active].id}` : undefined}
            aria-autocomplete="list"
          />
          <span className="ag-kbd" style={{ marginRight: 14 }}>Esc</span>
        </div>
        <div className="ag-palette-list" id="ag-palette-list" role="listbox" ref={list} aria-label="Results">
          {results.length === 0 && <div className="ag-small" style={{ padding: 18, textAlign: 'center' }}>No matches for “{query}”.</div>}
          {results.map((c, i) => {
            const header = c.group !== lastGroup ? c.group : null;
            lastGroup = c.group;
            return (
              <div key={c.id}>
                {header && <div className="ag-palette-group ag-cap">{header}</div>}
                <div
                  id={`ag-cmd-${c.id}`}
                  data-index={i}
                  role="option"
                  aria-selected={i === active}
                  className="ag-menu-item"
                  onMouseMove={() => setActive(i)}
                  onClick={() => c.run()}
                  style={{ padding: '9px 12px' }}
                >
                  <Icon name={c.icon} size={15} stroke={tokens.ink3} />
                  <span className="ag-grow ag-truncate">
                    <span style={{ color: tokens.ink, fontWeight: 500 }}>{c.label}</span>
                    {c.hint && <span className="ag-small" style={{ marginLeft: 8 }}>{c.hint}</span>}
                  </span>
                  {c.keys && (
                    <span className="ag-row" style={{ gap: 3 }}>
                      {c.keys.map((k) => <kbd key={k}>{displayKey(k)}</kbd>)}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
