// The Studio's primary destinations. The sidebar, the phone navigation, the command palette,
// breadcrumbs and keyboard shortcuts all read this one list so they never disagree.
//
// A "project-scoped" destination works on one project (agent). Its address carries the
// project id (`/pipeline/:agentId`); without one, the page uses the project selected in the
// project switcher, or asks which project to open.

import type { IconName } from '@/components/icons/Icon';

export type DestinationId =
  | 'create'
  | 'projects'
  | 'pipeline'
  | 'run'
  | 'test'
  | 'history'
  | 'marketplace'
  | 'export'
  | 'runtime'
  | 'settings';

export interface Destination {
  id: DestinationId;
  /** Base path; project-scoped pages append `/:agentId`. */
  path: string;
  label: string;
  icon: IconName;
  group: 'build' | 'operate' | 'ship' | 'system';
  /** Second key of the "g then key" navigation shortcut. */
  key: string;
  scoped: boolean;
  description: string;
}

export const DESTINATIONS: Destination[] = [
  { id: 'create', path: '/create', label: 'Create', icon: 'spark', group: 'build', key: 'c', scoped: false, description: 'Describe a job and design a new agent' },
  { id: 'projects', path: '/projects', label: 'Projects', icon: 'folder', group: 'build', key: 'p', scoped: false, description: 'Your agents, their versions, files and settings' },
  { id: 'pipeline', path: '/pipeline', label: 'Pipeline', icon: 'flow', group: 'build', key: 'l', scoped: true, description: 'Edit the agent graph visually' },
  { id: 'run', path: '/run', label: 'Run', icon: 'play', group: 'operate', key: 'r', scoped: true, description: 'Run an agent with a live console and trace' },
  { id: 'test', path: '/test', label: 'Test Lab', icon: 'beaker', group: 'operate', key: 't', scoped: true, description: 'Test cases, assertions and version comparison' },
  { id: 'history', path: '/history', label: 'History', icon: 'history', group: 'operate', key: 'h', scoped: false, description: 'Every run, with traces and usage' },
  { id: 'marketplace', path: '/marketplace', label: 'Marketplace', icon: 'store', group: 'ship', key: 'm', scoped: false, description: 'Templates, tools and MatrixHub catalogue' },
  { id: 'export', path: '/export', label: 'Export', icon: 'download', group: 'ship', key: 'e', scoped: true, description: 'Download, publish and deploy a version' },
  { id: 'runtime', path: '/runtime', label: 'Runtime', icon: 'cube', group: 'ship', key: 'd', scoped: true, description: 'Container build and registry publishing' },
  { id: 'settings', path: '/settings', label: 'Settings', icon: 'cog', group: 'system', key: 's', scoped: false, description: 'Models, appearance, defaults, data and account' },
];

export const GROUP_LABEL: Record<Destination['group'], string> = {
  build: 'Build',
  operate: 'Operate',
  ship: 'Ship',
  system: 'System',
};

export function destination(id: DestinationId): Destination {
  return DESTINATIONS.find((d) => d.id === id)!;
}

/** The address of a destination, for the given project when it is project-scoped. */
export function destinationPath(d: Destination, projectId?: string | null): string {
  return d.scoped && projectId ? `${d.path}/${encodeURIComponent(projectId)}` : d.path;
}

/** Which destination an address belongs to (for highlighting and breadcrumbs). */
export function destinationFor(pathname: string): Destination | null {
  if (pathname.startsWith('/agents')) return destination('projects');
  if (pathname.startsWith('/activity')) return destination('history');
  if (pathname.startsWith('/docker')) return destination('runtime');
  if (pathname.startsWith('/templates')) return destination('marketplace');
  if (pathname.startsWith('/generate')) return destination('create');
  const first = `/${pathname.split('/')[1] ?? ''}`;
  return DESTINATIONS.find((d) => d.path === first) ?? null;
}

/** Project pages: the tabs of one project, in order. */
export const PROJECT_TABS = [
  { id: 'overview', label: 'Overview', path: '' },
  { id: 'chat', label: 'Chat', path: 'chat' },
  { id: 'knowledge', label: 'Knowledge', path: 'knowledge' },
  { id: 'tools', label: 'Tools', path: 'tools' },
  { id: 'workflow', label: 'Workflow', path: 'workflow' },
  { id: 'files', label: 'Files', path: 'files' },
  { id: 'versions', label: 'Versions', path: 'versions' },
  { id: 'activity', label: 'Activity', path: 'activity' },
  { id: 'settings', label: 'Settings', path: 'settings' },
] as const;

export const projectPath = (agentId: string, tab = '') =>
  `/projects/${encodeURIComponent(agentId)}${tab ? `/${tab}` : ''}`;

/**
 * The phone drawer arranges the same destinations: "New agent" (Create) and search on top,
 * then the everyday places, the developer tools, and Settings at the bottom. Every
 * destination appears exactly once (a test checks it), so nothing is lost on a phone.
 */
export const DRAWER_PRIMARY: DestinationId[] = ['projects', 'marketplace', 'run', 'history'];
export const DRAWER_DEVELOPER: DestinationId[] = ['pipeline', 'test', 'export', 'runtime'];
export const DRAWER_FOOTER: DestinationId[] = ['settings'];
export const DRAWER_LABEL: Partial<Record<DestinationId, string>> = { create: 'New agent', projects: 'My agents' };

/** The most recently changed projects first; at most `limit`. Never invents entries. */
export function recentProjects<T extends { updated_at: string }>(projects: readonly T[] | null | undefined, limit = 5): T[] {
  if (!projects) return [];
  return [...projects].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)).slice(0, limit);
}

/** The project an address is about (`/projects/:id/…` or a scoped destination with an id). */
export function projectInPath(pathname: string): string | null {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const d = destinationFor(pathname);
  if (!d || !(d.id === 'projects' || d.scoped)) return null;
  try {
    return decodeURIComponent(parts[1]);
  } catch {
    return null;
  }
}
