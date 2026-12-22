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
  { id: 'create', path: '/create', label: 'New agent', icon: 'plus', group: 'build', key: 'c', scoped: false, description: 'Describe a job and create a new agent' },
  { id: 'projects', path: '/projects', label: 'My agents', icon: 'folder', group: 'build', key: 'p', scoped: false, description: 'Your agents (projects), their versions, files and settings' },
  { id: 'pipeline', path: '/pipeline', label: 'Pipeline', icon: 'flow', group: 'build', key: 'l', scoped: true, description: 'Edit the agent graph visually' },
  { id: 'run', path: '/run', label: 'Run', icon: 'play', group: 'operate', key: 'r', scoped: true, description: 'Run an agent with a live console and trace' },
  { id: 'test', path: '/test', label: 'Test Lab', icon: 'beaker', group: 'operate', key: 't', scoped: true, description: 'Test cases, assertions and version comparison' },
  { id: 'history', path: '/history', label: 'History', icon: 'history', group: 'operate', key: 'h', scoped: false, description: 'Every run, with traces and usage' },
  { id: 'marketplace', path: '/marketplace', label: 'Templates', icon: 'store', group: 'ship', key: 'm', scoped: false, description: 'Ready-made agent templates, the tool catalogue, MatrixHub and MCP servers (marketplace)' },
  { id: 'export', path: '/export', label: 'Export', icon: 'download', group: 'ship', key: 'e', scoped: true, description: 'Download the code, publish an API or deploy a version' },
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
/**
 * The sections of one agent. The ids and paths are the addresses (unchanged, so bookmarks and
 * links keep working); the labels are plain words, and the hint says what each one holds.
 */
export const PROJECT_TABS = [
  { id: 'overview', label: 'Overview', path: '', hint: 'Readiness, what the agent does, permissions, recent runs and version evidence' },
  { id: 'chat', label: 'Chat', path: 'chat', hint: 'Talk to the agent' },
  { id: 'knowledge', label: 'Knowledge', path: 'knowledge', hint: 'Add documents the agent searches and cites' },
  { id: 'settings', label: 'Configure', path: 'settings', hint: 'Name, AI model, secrets and the specification (settings)' },
  { id: 'files', label: 'Code', path: 'files', hint: 'The generated project files of each version (files)' },
  { id: 'tools', label: 'Tools', path: 'tools', hint: 'What the agent may use, and which actions wait for approval' },
  { id: 'workflow', label: 'Workflow', path: 'workflow', hint: 'The agents and tasks, and the order they run in' },
  { id: 'versions', label: 'Versions', path: 'versions', hint: 'Every approved version, with differences' },
  { id: 'activity', label: 'History', path: 'activity', hint: "This agent's runs and events (activity)" },
] as const;

export type ProjectTab = (typeof PROJECT_TABS)[number];
export type ProjectTabId = ProjectTab['id'];

export const projectPath = (agentId: string, tab = '') =>
  `/projects/${encodeURIComponent(agentId)}${tab ? `/${tab}` : ''}`;

/** The four everyday sections; the rest are one click away under "More" in Simple mode. */
export const SIMPLE_TABS: ProjectTabId[] = ['chat', 'knowledge', 'settings', 'files'];

interface AgentLike {
  id: string;
  runnable: boolean;
  connection_id?: string | null;
}

/**
 * The tabs shown in the workspace row, and those under "More". Advanced mode shows them all.
 * Simple mode shows the everyday four, with the code first for an agent that only exports.
 * Every tab stays reachable in both modes, at the same address.
 */
export function workspaceTabs(agent: Pick<AgentLike, 'runnable'>, advanced: boolean): { shown: ProjectTab[]; more: ProjectTab[] } {
  if (advanced) return { shown: [...PROJECT_TABS], more: [] };
  const order: ProjectTabId[] = agent.runnable ? SIMPLE_TABS : ['files', ...SIMPLE_TABS.filter((id) => id !== 'files')];
  const shown = order.map((id) => PROJECT_TABS.find((t) => t.id === id)!);
  return { shown, more: PROJECT_TABS.filter((t) => !order.includes(t.id)) };
}

/**
 * Where opening an agent from a list lands: Chat when it can run now, its code when it only
 * exports, otherwise the overview, which says what to set up next. /projects/:id itself is
 * always the overview.
 */
export function agentHomeTab(agent: Omit<AgentLike, 'id'>): '' | 'chat' | 'files' {
  if (!agent.runnable) return 'files';
  return agent.connection_id ? 'chat' : '';
}

export const agentHome = (agent: AgentLike) => projectPath(agent.id, agentHomeTab(agent));

/**
 * How the sidebar and the phone drawer arrange the destinations: the everyday places, then
 * the advanced tools (a group the user can expand or collapse, remembered), then Settings.
 * Every destination appears exactly once (a test checks it), so nothing is lost in either
 * mode or on a phone. Addresses, shortcuts and the command palette do not change.
 */
export const NAV_PRIMARY: DestinationId[] = ['create', 'projects', 'marketplace', 'history'];
export const NAV_ADVANCED: DestinationId[] = ['run', 'pipeline', 'test', 'export', 'runtime'];
export const NAV_FOOTER: DestinationId[] = ['settings'];
export const ADVANCED_NAV_LABEL = 'Advanced tools';

/** What the Simple / Advanced switch does (the stored preference is still "developer"). */
export const MODE_HINT =
  'Advanced shows every tool up front, plus specifications, ids and hashes, generated files, event traces and token counts. ' +
  'Simple keeps the same tools one click away. Neither mode changes what you are allowed to do, or any setting.';

/** Whether the advanced group shows: the user's own choice, else open in Advanced mode. */
export function advancedNavOpen(choice: boolean | null, advancedMode: boolean): boolean {
  return choice ?? advancedMode;
}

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
