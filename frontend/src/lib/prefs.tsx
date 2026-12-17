// Personal preferences kept in this browser: Simple vs Developer mode.
//
// Simple mode (the default) shows what an agent does in plain language. Developer mode adds
// the specification, versions, generated files, event traces, token counts and API details.

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

const KEY = 'ag.developer_mode';

interface Prefs {
  developer: boolean;
  setDeveloper: (on: boolean) => void;
}

const PrefsContext = createContext<Prefs | null>(null);

function initial(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function PrefsProvider({ children }: { children: ReactNode }) {
  const [developer, setState] = useState(initial);
  const setDeveloper = useCallback((on: boolean) => {
    setState(on);
    try {
      localStorage.setItem(KEY, on ? '1' : '0');
    } catch {
      /* storage unavailable: the choice lasts for this visit */
    }
  }, []);
  const value = useMemo(() => ({ developer, setDeveloper }), [developer, setDeveloper]);
  return <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>;
}

export function usePrefs(): Prefs {
  const value = useContext(PrefsContext);
  if (!value) throw new Error('usePrefs must be used inside <PrefsProvider>');
  return value;
}
