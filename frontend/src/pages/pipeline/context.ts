// What the inspector and the list view need from the editor: the draft, the catalogue and the
// edit operations. Every change goes through `apply`, which records an undo step.

import { createContext, useContext } from 'react';
import type { CatalogTool, Spec } from '@/api/types';
import type { EditResult } from '@/lib/graph/edit';
import type { Graph, Selection } from '@/lib/graph/types';
import type { Issue } from '@/lib/graph/validate';

export interface PipelineContextValue {
  spec: Spec;
  graph: Graph;
  catalog: CatalogTool[];
  developer: boolean;
  /** The project (agent) id, for links to its other pages. */
  projectId: string;
  runnable: boolean;
  issues: Map<string, Issue[]>;
  /** Record a change. Changes with the same `group` (typing in one field) are one undo step. */
  apply: (next: Spec, group?: string | null) => void;
  /** Apply an edit that may be refused; a refusal is announced instead. */
  attempt: (result: EditResult, success?: string) => boolean;
  /** End the current typing group (on blur). */
  seal: () => void;
  select: (selection: Selection) => void;
  /** Remove a node (asks first when it is not trivial). */
  remove: (key: string) => void;
  /** Rename an id and follow it with the selection and layout. */
  rename: (kind: 'task' | 'agent' | 'tool', from: string, to: string) => boolean;
  announce: (message: string) => void;
}

export const PipelineContext = createContext<PipelineContextValue | null>(null);

export function usePipeline(): PipelineContextValue {
  const value = useContext(PipelineContext);
  if (!value) throw new Error('usePipeline must be used inside the Pipeline editor');
  return value;
}
