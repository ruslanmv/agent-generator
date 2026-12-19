import { describe, expect, it } from 'vitest';
import {
  DESTINATIONS,
  DRAWER_DEVELOPER,
  DRAWER_FOOTER,
  DRAWER_PRIMARY,
  destination,
  destinationFor,
  destinationPath,
  projectInPath,
  projectPath,
  recentProjects,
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

  it('puts every destination in the phone drawer exactly once', () => {
    // "New agent" (Create) sits at the top of the drawer, outside the lists.
    const inDrawer = ['create', ...DRAWER_PRIMARY, ...DRAWER_DEVELOPER, ...DRAWER_FOOTER];
    expect(new Set(inDrawer).size).toBe(inDrawer.length);
    expect([...inDrawer].sort()).toEqual(DESTINATIONS.map((d) => d.id).sort());
    expect(DRAWER_DEVELOPER).toEqual(['pipeline', 'test', 'export', 'runtime']);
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
