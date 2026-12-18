// Theme accent. The active swatch is written to CSS variables (`--ag-accent`, `-dim`, `-hi`)
// that every component reads through `tokens`. Dark theme uses the swatch's lighter tint
// so text, links and focus rings keep their contrast.

import { ACCENTS, type AccentId } from '@/styles/tokens';

export const ACCENT_KEY = 'ag.accent';

export function isAccent(value: unknown): value is AccentId {
  return typeof value === 'string' && ACCENTS.some((a) => a.id === value);
}

export function storedAccent(): AccentId {
  try {
    const stored = window.localStorage.getItem(ACCENT_KEY);
    if (isAccent(stored)) return stored;
  } catch {
    /* storage unavailable */
  }
  return ACCENTS[0].id;
}

/** Write the accent's CSS variables for the given theme. */
export function applyAccent(id: AccentId, theme: 'light' | 'dark'): void {
  if (typeof document === 'undefined') return;
  const swatch = ACCENTS.find((a) => a.id === id) ?? ACCENTS[0];
  const root = document.documentElement.style;
  if (theme === 'dark') {
    root.setProperty('--ag-accent', swatch.dark);
    // Dark theme derives -hi and -dim from the accent in global.css.
    root.removeProperty('--ag-accent-dim');
    root.removeProperty('--ag-accent-hi');
  } else {
    root.setProperty('--ag-accent', swatch.value);
    root.setProperty('--ag-accent-dim', swatch.dim);
    root.setProperty('--ag-accent-hi', swatch.hi);
  }
}
