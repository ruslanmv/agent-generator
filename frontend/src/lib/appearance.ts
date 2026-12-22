// Appearance on <html>: theme, density and accent, plus the device storage helpers that
// lib/prefs uses. Kept separate from the provider so it can run before React renders.

import type { AccentId } from '@/styles/tokens';
import { applyAccent, storedAccent } from './accent';

export type ThemePref = 'light' | 'dark' | 'system';
export type Density = 'comfortable' | 'compact';

export const KEYS = {
  developer: 'ag.developer_mode',
  /** "Advanced tools" navigation group: '1' open, '0' closed, absent: follow the mode. */
  advancedNav: 'ag.nav_advanced_open',
  theme: 'ag.theme',
  density: 'ag.density',
  sidebar: 'ag.sidebar_collapsed',
  shortcuts: 'ag.shortcuts',
} as const;

export function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: the choice lasts for this visit */
  }
}

export function storedTheme(): ThemePref {
  const value = read(KEYS.theme);
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
}

export function storedDensity(): Density {
  return read(KEYS.density) === 'compact' ? 'compact' : 'comfortable';
}

export const darkQuery = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

export function resolveTheme(theme: ThemePref): 'light' | 'dark' {
  if (theme === 'system') return darkQuery()?.matches ? 'dark' : 'light';
  return theme;
}

export function applyAppearance(theme: 'light' | 'dark', density: Density, accent: AccentId): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.density = density;
  applyAccent(accent, theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  meta?.setAttribute('content', theme === 'dark' ? '#0b0f16' : '#f6f7f9');
}

/** Apply stored appearance before React renders. */
export function bootAppearance(): void {
  if (typeof document === 'undefined') return;
  applyAppearance(resolveTheme(storedTheme()), storedDensity(), storedAccent());
}

