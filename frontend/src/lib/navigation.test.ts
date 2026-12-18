import { describe, expect, it } from 'vitest';
import { DESTINATIONS, destination, destinationFor, destinationPath, projectPath } from './navigation';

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
});
