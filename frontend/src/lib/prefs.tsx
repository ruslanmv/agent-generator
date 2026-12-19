// Personal preferences kept on this device: mode, appearance and workspace layout.
//
// Simple mode (the default) shows what an agent does in plain language. Developer mode adds
// specifications, ids and hashes, generated files, event traces and token counts. Developer
// mode is a presentation preference only — it never grants access to anything.
//
// Appearance (theme, accent, density) is applied to <html> before the first render by
// `bootAppearance()` so the page never flashes the wrong theme.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ACCENTS, type AccentId } from '@/styles/tokens';
import { ACCENT_KEY, isAccent, storedAccent } from './accent';
import { applyAppearance, darkQuery, read, storedDensity, storedTheme, write, KEYS, type Density, type ThemePref } from './appearance';

export type { Density, ThemePref } from './appearance';

interface Prefs {
  developer: boolean;
  setDeveloper: (on: boolean) => void;
  theme: ThemePref;
  resolvedTheme: 'light' | 'dark';
  setTheme: (theme: ThemePref) => void;
  density: Density;
  setDensity: (density: Density) => void;
  accent: AccentId;
  setAccent: (accent: AccentId) => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  /** The "Advanced tools" navigation group: the user's choice, or null (follow the mode). */
  advancedNavChoice: boolean | null;
  setAdvancedNavChoice: (open: boolean) => void;
  /** Two-key "g then x" navigation shortcuts (modifier shortcuts are always on). */
  shortcuts: boolean;
  setShortcuts: (on: boolean) => void;
}

const PrefsContext = createContext<Prefs | null>(null);

export function PrefsProvider({ children }: { children: ReactNode }) {
  const [developer, setDeveloperState] = useState(() => read(KEYS.developer) === '1');
  const [theme, setThemeState] = useState<ThemePref>(storedTheme);
  const [systemDark, setSystemDark] = useState(() => Boolean(darkQuery()?.matches));
  const [density, setDensityState] = useState<Density>(storedDensity);
  const [accent, setAccentState] = useState<AccentId>(storedAccent);
  const [sidebarCollapsed, setSidebarState] = useState(() => read(KEYS.sidebar) === '1');
  const [advancedNavChoice, setAdvancedNavState] = useState<boolean | null>(() => {
    const stored = read(KEYS.advancedNav);
    return stored === '1' ? true : stored === '0' ? false : null;
  });
  const [shortcuts, setShortcutsState] = useState(() => read(KEYS.shortcuts) !== '0');

  useEffect(() => {
    const query = darkQuery();
    if (!query) return;
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  const resolvedTheme: 'light' | 'dark' = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;

  useEffect(() => {
    applyAppearance(resolvedTheme, density, accent);
  }, [resolvedTheme, density, accent]);

  const setDeveloper = useCallback((on: boolean) => {
    setDeveloperState(on);
    write(KEYS.developer, on ? '1' : '0');
  }, []);
  const setTheme = useCallback((next: ThemePref) => {
    setThemeState(next);
    write(KEYS.theme, next);
  }, []);
  const setDensity = useCallback((next: Density) => {
    setDensityState(next);
    write(KEYS.density, next);
  }, []);
  const setAccent = useCallback((next: AccentId) => {
    const id = isAccent(next) ? next : ACCENTS[0].id;
    setAccentState(id);
    write(ACCENT_KEY, id);
  }, []);
  const setSidebarCollapsed = useCallback((collapsed: boolean) => {
    setSidebarState(collapsed);
    write(KEYS.sidebar, collapsed ? '1' : '0');
  }, []);
  const setAdvancedNavChoice = useCallback((open: boolean) => {
    setAdvancedNavState(open);
    write(KEYS.advancedNav, open ? '1' : '0');
  }, []);
  const setShortcuts = useCallback((on: boolean) => {
    setShortcutsState(on);
    write(KEYS.shortcuts, on ? '1' : '0');
  }, []);

  const value = useMemo<Prefs>(
    () => ({
      developer,
      setDeveloper,
      theme,
      resolvedTheme,
      setTheme,
      density,
      setDensity,
      accent,
      setAccent,
      sidebarCollapsed,
      setSidebarCollapsed,
      advancedNavChoice,
      setAdvancedNavChoice,
      shortcuts,
      setShortcuts,
    }),
    [developer, setDeveloper, theme, resolvedTheme, setTheme, density, setDensity, accent, setAccent, sidebarCollapsed, setSidebarCollapsed, advancedNavChoice, setAdvancedNavChoice, shortcuts, setShortcuts],
  );
  return <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>;
}

export function usePrefs(): Prefs {
  const value = useContext(PrefsContext);
  if (!value) throw new Error('usePrefs must be used inside <PrefsProvider>');
  return value;
}
