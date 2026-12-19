// The project switcher in the top bar: shows the selected project and lets the user pick
// another (searchable). Project-scoped pages follow the selection. With `heading` it is the
// phone top bar's title: the page name above the project name, and a full-width list.

import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Icon } from '@/components/icons/Icon';
import { Pill } from '@/components/primitives/Pill';
import { Spinner } from '@/components/ui/feedback';
import { destinationFor, destinationPath, projectPath } from '@/lib/navigation';
import { useProjects } from '@/lib/project-context';
import { tokens } from '@/styles/tokens';

export function ProjectSwitcher({ compact = false, heading }: { compact?: boolean; heading?: string }) {
  const { projects, current, projectId, setProjectId, loading } = useProjects();
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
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

  const choose = (id: string) => {
    setProjectId(id);
    setOpen(false);
    setQuery('');
    // On a project-scoped page, switch that page to the chosen project; elsewhere open it.
    const here = destinationFor(location.pathname);
    if (here?.scoped) navigate(destinationPath(here, id));
    else if (location.pathname.startsWith('/projects/')) navigate(projectPath(id));
  };

  const filtered = (projects ?? []).filter((p) => !query || p.name.toLowerCase().includes(query.toLowerCase()));
  const label = current?.name ?? (projectId && !projects ? 'Loading…' : 'Select a project');

  return (
    <div ref={box} style={{ position: heading ? 'static' : 'relative', minWidth: 0, maxWidth: heading ? '100%' : compact ? 180 : 260 }}>
      {heading ? (
        <button
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={`${heading}: ${label}. Change project`}
          onClick={() => setOpen(!open)}
          className="ag-mobile-titlebtn"
        >
          <span className="ag-mobile-titlebtn-kicker">{heading}</span>
          <span className="ag-mobile-titlebtn-main">
            <span className="ag-truncate">{label}</span>
            <Icon name="chev-d" size={12} />
          </span>
        </button>
      ) : (
        <button
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={`Project: ${label}. Change project`}
          onClick={() => setOpen(!open)}
          className="ag-btn ag-btn-ghost ag-btn-sm"
          style={{ maxWidth: '100%', justifyContent: 'flex-start', gap: 8 }}
        >
          <Icon name="folder" size={14} stroke={tokens.muted} />
          <span className="ag-truncate" style={{ fontWeight: 500 }}>{label}</span>
          {current?.version && !compact && <span className="ag-small ag-mono">v{current.version}</span>}
          <Icon name="chev-d" size={12} stroke={tokens.muted} />
        </button>
      )}
      {open && (
        <div className={heading ? 'ag-menu ag-menu-sheet' : 'ag-menu'} style={heading ? undefined : { top: 40, left: 0, width: 320 }}>
          <div style={{ padding: 4 }}>
            <input
              ref={search}
              className="ag-input"
              placeholder="Find a project…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Find a project"
              style={{ height: 32 }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && filtered[0]) choose(filtered[0].id);
              }}
            />
          </div>
          <div role="listbox" aria-label="Projects" style={{ maxHeight: 320, overflow: 'auto', marginTop: 4 }}>
            {loading && !projects && (
              <div className="ag-row ag-small" style={{ padding: 10 }}><Spinner /> Loading projects…</div>
            )}
            {projects && filtered.length === 0 && (
              <div className="ag-small" style={{ padding: 10 }}>{projects.length ? 'No project matches.' : 'You have no projects yet.'}</div>
            )}
            {filtered.map((p) => (
              <button
                key={p.id}
                type="button"
                role="option"
                aria-selected={p.id === projectId}
                className="ag-menu-item"
                onClick={() => choose(p.id)}
              >
                <Icon name={p.id === projectId ? 'check' : 'agent'} size={14} stroke={p.id === projectId ? tokens.accent : tokens.muted} />
                <span className="ag-grow ag-truncate">{p.name}</span>
                {!p.runnable && <Pill>export only</Pill>}
              </button>
            ))}
          </div>
          <div className="ag-menu-sep" />
          <button type="button" className="ag-menu-item" onClick={() => { setOpen(false); navigate('/create'); }}>
            <Icon name="plus" size={14} /> New agent
          </button>
          <button type="button" className="ag-menu-item" onClick={() => { setOpen(false); navigate('/projects'); }}>
            <Icon name="folder" size={14} /> All projects
          </button>
        </div>
      )}
    </div>
  );
}
