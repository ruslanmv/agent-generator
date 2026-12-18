// Account preferences: stored on the server, so they follow the account to every device.
// (Appearance — theme, accent, density, sidebar — stays per device in lib/prefs.)
//
// Document (GET/PUT /api/v1/preferences, validated strictly by the server):
//
//   new_agent: {                         pre-fills a NEW agent; existing agents never change
//     framework:       'langgraph' | 'crewai' | 'crewai_flow' | 'react' | 'watsonx_orchestrate' | null
//     connection_id:   string | null      an owned connection id, or 'managed'
//     model:           string | null      only together with connection_id
//     planner:         'auto' | 'model' | 'rules'
//     max_steps, max_tool_calls, timeout_seconds, memory_turns, knowledge_top_k: number | null
//   }                                     null = no preference: keep the drafted value
//   ui:        { landing: 'auto' | 'projects' | 'create', default_developer_mode: boolean }
//   shortcuts: { sequences: boolean }     two-key navigation on a device that never chose
//
// usePreferences() returns
//   { status: 'loading' | 'ready' | 'error', preferences: AccountPreferences | null,
//     error, notices: string[], updatedAt: string | null,
//     reload(), saving,
//     save(next)     → Promise<AccountPreferences>  replace the document (throws the ApiError)
//     update(change) → Promise<AccountPreferences>  apply change(latest) — saves are queued,
//                                                   so quick successive edits never undo each other }
//
// Apply new-agent defaults with initialModelChoice() and applyNewAgentDefaults() from
// lib/new-agent-defaults. The provider is mounted once inside the signed-in app (App.tsx).

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { preferences as api } from '@/api/settings';
import { KEYS, read } from './appearance';
import { normalizePreferences, type AccountPreferences } from './new-agent-defaults';
import { usePrefs } from './prefs';
import { useSession } from './session';

export type { AccountPreferences } from './new-agent-defaults';

interface PreferencesValue {
  status: 'loading' | 'ready' | 'error';
  preferences: AccountPreferences | null;
  error: Error | null;
  /** Saved values the server could not apply (for example a deleted connection). */
  notices: string[];
  updatedAt: string | null;
  saving: boolean;
  reload: () => void;
  save: (next: AccountPreferences) => Promise<AccountPreferences>;
  update: (change: (latest: AccountPreferences) => AccountPreferences) => Promise<AccountPreferences>;
}

const PreferencesContext = createContext<PreferencesValue | null>(null);

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const { user } = useSession();
  const userId = user?.id ?? null;
  const device = usePrefs();
  const deviceRef = useRef(device);
  deviceRef.current = device;
  const [status, setStatus] = useState<PreferencesValue['status']>('loading');
  const [preferences, setPreferences] = useState<AccountPreferences | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [notices, setNotices] = useState<string[]>([]);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [tick, setTick] = useState(0);
  // The last document the server confirmed, and the queue of pending saves.
  const confirmed = useRef<AccountPreferences | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    let active = true;
    setStatus('loading');
    setPreferences(null);
    api
      .get()
      .then((out) => {
        if (!active) return;
        const prefs = normalizePreferences(out);
        confirmed.current = prefs;
        setPreferences(prefs);
        setNotices(out.notices ?? []);
        setUpdatedAt(out.updated_at ?? null);
        setError(null);
        setStatus('ready');
        // Account defaults for devices that have never chosen (the device choice wins after).
        if (read(KEYS.developer) === null) deviceRef.current.setDeveloper(prefs.ui.default_developer_mode);
        if (read(KEYS.shortcuts) === null) deviceRef.current.setShortcuts(prefs.shortcuts.sequences);
      })
      .catch((err: Error) => {
        if (!active) return;
        setError(err);
        setStatus('error');
      });
    return () => {
      active = false;
    };
  }, [userId, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  const enqueue = useCallback((next: () => AccountPreferences) => {
    const run = async () => {
      setSaving(true);
      try {
        const out = await api.put(next());
        const prefs = normalizePreferences(out);
        confirmed.current = prefs;
        setPreferences(prefs);
        setNotices(out.notices ?? []);
        setUpdatedAt(out.updated_at ?? null);
        setError(null);
        setStatus('ready');
        return prefs;
      } finally {
        setSaving(false);
      }
    };
    const result = queue.current.then(run, run);
    queue.current = result.catch(() => undefined);
    return result;
  }, []);

  const save = useCallback((next: AccountPreferences) => enqueue(() => next), [enqueue]);
  const update = useCallback(
    (change: (latest: AccountPreferences) => AccountPreferences) =>
      enqueue(() => {
        if (!confirmed.current) throw new Error('Your preferences are not loaded yet.');
        return change(confirmed.current);
      }),
    [enqueue],
  );

  const value = useMemo<PreferencesValue>(
    () => ({ status, preferences, error, notices, updatedAt, saving, reload, save, update }),
    [status, preferences, error, notices, updatedAt, saving, reload, save, update],
  );
  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences(): PreferencesValue {
  const value = useContext(PreferencesContext);
  if (!value) throw new Error('usePreferences must be used inside <PreferencesProvider>');
  return value;
}
