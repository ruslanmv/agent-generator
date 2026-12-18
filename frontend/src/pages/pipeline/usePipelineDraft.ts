// The draft specification being edited in the Pipeline, with undo/redo.
//
// The draft starts as the project's current version. While it differs, it is kept in this
// tab's sessionStorage (scoped by account, project and the version it is based on) so a
// refresh keeps the edits. If the project's current version changes underneath an unsaved
// draft, the draft is marked stale and the user decides: discard it, or keep it and save
// over the newer version knowingly. Nothing is merged silently.

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Spec } from '@/api/types';
import { sameSpec } from '@/lib/graph/canonical';
import { canRedo, canUndo, commit, initHistory, redo, seal, undo, type History } from '@/lib/graph/history';
import { browserStore, draftKey, readDraft, removeKey, writeDraft } from '@/lib/graph/storage';

export interface DraftBase {
  version: number;
  hash: string;
  spec: Spec;
}

interface State {
  history: History<Spec>;
  /** The version the draft was started from (its spec, when known). */
  basis: { version: number | null; hash: string | null; spec: Spec };
  /** Set when the project moved to a newer version while this draft was unsaved. */
  stale: { draftVersion: number | null } | null;
}

function initial(base: DraftBase, key: string): State {
  const saved = readDraft(browserStore('session'), key);
  if (saved && !sameSpec(saved.spec, base.spec)) {
    const stale = saved.baseHash !== base.hash;
    return {
      history: { past: [base.spec], present: saved.spec, future: [], group: null },
      basis: { version: saved.baseVersion, hash: saved.baseHash, spec: base.spec },
      stale: stale ? { draftVersion: saved.baseVersion } : null,
    };
  }
  return fresh(base);
}

function fresh(base: DraftBase): State {
  return { history: initHistory(base.spec), basis: { version: base.version, hash: base.hash, spec: base.spec }, stale: null };
}

export interface PipelineDraft {
  spec: Spec;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  stale: State['stale'];
  /** Restored from this tab's storage after a refresh. */
  restored: boolean;
  apply: (next: Spec, group?: string | null) => void;
  seal: () => void;
  undo: () => void;
  redo: () => void;
  discard: () => void;
  /** Keep a stale draft and base it on the current version from now on. */
  keep: () => void;
  /** Start over from a version the server just stored (after saving). */
  adopt: (base: DraftBase) => void;
}

export function usePipelineDraft(userId: string, agentId: string, base: DraftBase): PipelineDraft {
  const key = draftKey(userId, agentId);
  const [state, setState] = useState<State>(() => initial(base, key));
  const [restored, setRestored] = useState(() => state.history.present !== base.spec);

  // The project's current version changed (saved here, restored elsewhere, reloaded).
  useEffect(() => {
    setState((s) => {
      if (s.basis.hash === base.hash) return s;
      const present = s.history.present;
      if (sameSpec(present, base.spec) || sameSpec(present, s.basis.spec)) return fresh(base);
      return { ...s, stale: s.stale ?? { draftVersion: s.basis.version } };
    });
  }, [base]);

  const dirty = useMemo(() => !sameSpec(state.history.present, base.spec), [state.history.present, base.spec]);

  // Keep the unsaved draft for a refresh of this tab; forget it once it matches the version.
  useEffect(() => {
    const store = browserStore('session');
    if (dirty) writeDraft(store, key, { baseVersion: state.basis.version, baseHash: state.basis.hash, spec: state.history.present });
    else removeKey(store, key);
  }, [dirty, key, state.basis.version, state.basis.hash, state.history.present]);

  // Warn before leaving the page with unsaved edits.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const apply = useCallback((next: Spec, group: string | null = null) => {
    setState((s) => ({ ...s, history: commit(s.history, next, group) }));
  }, []);
  const doSeal = useCallback(() => setState((s) => ({ ...s, history: seal(s.history) })), []);
  const doUndo = useCallback(() => setState((s) => ({ ...s, history: undo(s.history) })), []);
  const doRedo = useCallback(() => setState((s) => ({ ...s, history: redo(s.history) })), []);
  const discard = useCallback(() => {
    removeKey(browserStore('session'), key);
    setRestored(false);
    setState(fresh(base));
  }, [base, key]);
  const keep = useCallback(() => {
    setState((s) => ({ ...s, basis: { version: base.version, hash: base.hash, spec: base.spec }, stale: null }));
  }, [base]);
  const adopt = useCallback(
    (next: DraftBase) => {
      removeKey(browserStore('session'), key);
      setRestored(false);
      setState(fresh(next));
    },
    [key],
  );

  return {
    spec: state.history.present,
    dirty,
    canUndo: canUndo(state.history),
    canRedo: canRedo(state.history),
    stale: state.stale,
    restored,
    apply,
    seal: doSeal,
    undo: doUndo,
    redo: doRedo,
    discard,
    keep,
    adopt,
  };
}
