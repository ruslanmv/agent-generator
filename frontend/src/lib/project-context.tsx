// The project the user is working on, shared by every project-scoped page.
//
// The selection is remembered per account on this device (never across accounts), so the
// Pipeline, Run, Test Lab, Export and Runtime pages open the same project as the user moves
// between them. The list of projects comes from the server; a remembered id that the server
// no longer returns (deleted, or belongs to someone else) is dropped, never shown.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { agents } from '@/api/endpoints';
import type { AgentSummary } from '@/api/types';
import { useSession } from './session';

interface ProjectContextValue {
  /** The selected project id (may be set before the list has loaded). */
  projectId: string | null;
  setProjectId: (id: string | null) => void;
  /** Projects owned by the user, newest first; null until loaded. */
  projects: AgentSummary[] | null;
  /** The selected project's summary, once the list is loaded. */
  current: AgentSummary | null;
  loading: boolean;
  error: Error | null;
  /** Refresh after creating, renaming or deleting a project. */
  reload: () => Promise<void>;
}

const ProjectContext = createContext<ProjectContextValue | null>(null);

const storageKey = (userId: string) => `ag.project.${userId}`;

function readStored(userId: string | undefined): string | null {
  if (!userId) return null;
  try {
    return window.localStorage.getItem(storageKey(userId));
  } catch {
    return null;
  }
}

export function ProjectProvider({ children }: { children: ReactNode }) {
  const { user } = useSession();
  const userId = user?.id;
  const [projectId, setProjectIdState] = useState<string | null>(() => readStored(userId));
  const [projects, setProjects] = useState<AgentSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  // A different account on the same device starts from its own selection.
  useEffect(() => {
    setProjectIdState(readStored(userId));
    setProjects(null);
  }, [userId]);

  const setProjectId = useCallback(
    (id: string | null) => {
      setProjectIdState(id);
      if (!userId) return;
      try {
        if (id) window.localStorage.setItem(storageKey(userId), id);
        else window.localStorage.removeItem(storageKey(userId));
      } catch {
        /* storage unavailable: the selection lasts for this visit */
      }
    },
    [userId],
  );

  const reload = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    try {
      const list = await agents.list();
      setProjects(list);
      setError(null);
    } catch (e) {
      setError(e as Error);
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Drop a remembered selection the server no longer lists.
  useEffect(() => {
    if (projects && projectId && !projects.some((p) => p.id === projectId)) setProjectId(null);
  }, [projects, projectId, setProjectId]);

  const current = useMemo(
    () => (projects && projectId ? projects.find((p) => p.id === projectId) ?? null : null),
    [projects, projectId],
  );

  const value = useMemo<ProjectContextValue>(
    () => ({ projectId, setProjectId, projects, current, loading, error, reload }),
    [projectId, setProjectId, projects, current, loading, error, reload],
  );
  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}

export function useProjects(): ProjectContextValue {
  const value = useContext(ProjectContext);
  if (!value) throw new Error('useProjects must be used inside <ProjectProvider>');
  return value;
}

/**
 * Make the project in the current address the selected project.
 *
 * An id the loaded list does not contain triggers one refresh (it may have just been
 * created); if it is still absent it is not selected — the page itself shows "not found".
 */
export function useSelectProject(agentId: string | undefined): void {
  const { projectId, setProjectId, projects, reload } = useProjects();
  const refreshed = useRef<string | null>(null);
  useEffect(() => {
    if (!agentId || agentId === projectId) return;
    if (projects && !projects.some((p) => p.id === agentId)) {
      if (refreshed.current !== agentId) {
        refreshed.current = agentId;
        void reload();
      }
      return;
    }
    setProjectId(agentId);
  }, [agentId, projectId, projects, setProjectId, reload]);
}
