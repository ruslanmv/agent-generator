import { describe, expect, it } from 'vitest';
import {
  DESTINATIONS,
  NAV_ADVANCED,
  NAV_FOOTER,
  NAV_PRIMARY,
  PROJECT_TABS,
  SIMPLE_TABS,
  advancedNavOpen,
  agentHome,
  agentHomeTab,
  destination,
  destinationFor,
  destinationPath,
  projectInPath,
  projectPath,
  recentProjects,
  workspaceTabs,
} from './navigation';

describe('navigation', () => {
  it('has the ten Studio destinations with unique shortcut keys', () => {
    expect(DESTINATIONS.map((d) => d.id)).toEqual([
      'create', 'projects', 'pipeline', 'run', 'test', 'history', 'marketplace', 'export', 'runtime', 'settings',
    ]);
    expect(new Set(DESTINATIONS.map((d) => d.key)).size).toBe(DESTINATIONS.length);
  });

  it('builds project-scoped addresses only for scoped destinations', () => {
    expect(destinationPath(destination('pipeline'), 'a b')).toBe('/pipeline/a%20b');
    expect(destinationPath(destination('pipeline'), null)).toBe('/pipeline');
    expect(destinationPath(destination('history'), 'x')).toBe('/history');
    expect(projectPath('p1')).toBe('/projects/p1');
    expect(projectPath('p1', 'files')).toBe('/projects/p1/files');
  });

  it('maps current and legacy addresses to their destination', () => {
    expect(destinationFor('/run/abc')?.id).toBe('run');
    expect(destinationFor('/projects/abc/files')?.id).toBe('projects');
    expect(destinationFor('/agents/abc')?.id).toBe('projects');
    expect(destinationFor('/activity/r1')?.id).toBe('history');
    expect(destinationFor('/docker')?.id).toBe('runtime');
    expect(destinationFor('/templates')?.id).toBe('marketplace');
    expect(destinationFor('/nowhere')).toBeNull();
  });

  it('puts every destination in the sidebar and drawer sections exactly once', () => {
    const listed = [...NAV_PRIMARY, ...NAV_ADVANCED, ...NAV_FOOTER];
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual(DESTINATIONS.map((d) => d.id).sort());
    expect(NAV_PRIMARY).toEqual(['create', 'projects', 'marketplace', 'history']);
    expect(NAV_ADVANCED).toEqual(['run', 'pipeline', 'test', 'export', 'runtime']);
    expect(NAV_FOOTER).toEqual(['settings']);
  });

  it('keeps addresses and shortcut keys while labels speak plainly', () => {
    expect(destination('create')).toMatchObject({ path: '/create', key: 'c', label: 'New agent' });
    expect(destination('projects')).toMatchObject({ path: '/projects', key: 'p', label: 'My agents' });
    expect(destination('marketplace')).toMatchObject({ path: '/marketplace', key: 'm', label: 'Templates' });
    expect(destination('export').path).toBe('/export');
    expect(destination('runtime').path).toBe('/runtime');
  });

  it('opens the advanced tools by the user\'s choice, else by the mode', () => {
    expect(advancedNavOpen(null, false)).toBe(false); // Simple mode: closed by default
    expect(advancedNavOpen(null, true)).toBe(true); // Advanced mode: open by default
    expect(advancedNavOpen(true, false)).toBe(true); // a remembered choice wins
    expect(advancedNavOpen(false, true)).toBe(false);
  });

  it('keeps every agent section at its address, with plain labels', () => {
    // The paths are the addresses (bookmarks, links, Back); renaming a label never moves one.
    expect(PROJECT_TABS.map((t) => [t.id, t.path])).toEqual([
      ['overview', ''],
      ['chat', 'chat'],
      ['knowledge', 'knowledge'],
      ['settings', 'settings'],
      ['files', 'files'],
      ['tools', 'tools'],
      ['workflow', 'workflow'],
      ['versions', 'versions'],
      ['activity', 'activity'],
    ]);
    const label = (id: string) => PROJECT_TABS.find((t) => t.id === id)!.label;
    expect([label('settings'), label('files'), label('activity')]).toEqual(['Configure', 'Code', 'History']);
    for (const t of PROJECT_TABS) expect(t.hint.length).toBeGreaterThan(10);
  });

  it('shows every agent section in Advanced mode and keeps the rest one click away in Simple mode', () => {
    const runnable = { runnable: true };
    const advanced = workspaceTabs(runnable, true);
    expect(advanced.shown.map((t) => t.id)).toEqual(PROJECT_TABS.map((t) => t.id));
    expect(advanced.more).toEqual([]);

    const simple = workspaceTabs(runnable, false);
    expect(simple.shown.map((t) => t.id)).toEqual(SIMPLE_TABS);
    expect(simple.shown.map((t) => t.label)).toEqual(['Chat', 'Knowledge', 'Configure', 'Code']);
    expect(simple.more.map((t) => t.id)).toEqual(['overview', 'tools', 'workflow', 'versions', 'activity']);

    // Nothing is lost: shown + more is every section, exactly once, in both modes.
    for (const agent of [{ runnable: true }, { runnable: false }]) {
      for (const mode of [true, false]) {
        const { shown, more } = workspaceTabs(agent, mode);
        expect([...shown, ...more].map((t) => t.id).sort()).toEqual(PROJECT_TABS.map((t) => t.id).sort());
      }
    }
    // An export-only agent puts its code first.
    expect(workspaceTabs({ runnable: false }, false).shown[0].id).toBe('files');
  });

  it('opens an agent where it is useful: chat, code, or the overview that says what to set up', () => {
    expect(agentHomeTab({ runnable: true, connection_id: 'c1' })).toBe('chat');
    expect(agentHomeTab({ runnable: true, connection_id: null })).toBe('');
    expect(agentHomeTab({ runnable: false, connection_id: 'c1' })).toBe('files');
    expect(agentHome({ id: 'a b', runnable: true, connection_id: 'c1' })).toBe('/projects/a%20b/chat');
    expect(agentHome({ id: 'x', runnable: true })).toBe('/projects/x');
  });

  it('lists recent projects newest first, from real entries only', () => {
    const projects = [
      { id: 'old', updated_at: '2026-01-01T00:00:00Z' },
      { id: 'new', updated_at: '2026-03-01T00:00:00Z' },
      { id: 'mid', updated_at: '2026-02-01T00:00:00Z' },
    ];
    expect(recentProjects(projects).map((p) => p.id)).toEqual(['new', 'mid', 'old']);
    expect(recentProjects(projects, 2).map((p) => p.id)).toEqual(['new', 'mid']);
    expect(recentProjects(null)).toEqual([]);
    expect(recentProjects([])).toEqual([]);
    expect(projects[0].id).toBe('old'); // the input is not reordered
  });

  it('finds the project an address is about', () => {
    expect(projectInPath('/projects/abc/chat')).toBe('abc');
    expect(projectInPath('/projects/a%20b')).toBe('a b');
    expect(projectInPath('/run/abc')).toBe('abc');
    expect(projectInPath('/history/run-1')).toBeNull();
    expect(projectInPath('/settings/models')).toBeNull();
    expect(projectInPath('/projects')).toBeNull();
  });
});
