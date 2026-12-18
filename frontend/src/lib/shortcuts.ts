// Keyboard shortcuts: one registry for the handlers, the help dialog and Settings.
//
// Modifier shortcuts (Ctrl/⌘ + key) always work. Two-key navigation ("g" then a letter)
// can be switched off in Settings for people who use single-key screen-reader commands.
// No shortcut fires while the user is typing in a field, except those marked `inInputs`.

import { useEffect, useRef } from 'react';
import { DESTINATIONS } from './navigation';

export type ShortcutScope = 'Global' | 'Navigation' | 'Pipeline' | 'Run and Test Lab' | 'Create';

export interface ShortcutDef {
  id: string;
  /** Display form; "Mod" renders as ⌘ on Apple devices and Ctrl elsewhere. */
  keys: string[];
  description: string;
  scope: ShortcutScope;
}

export const isApple =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

export function displayKey(key: string): string {
  if (key === 'Mod') return isApple ? '⌘' : 'Ctrl';
  if (key === 'Shift') return isApple ? '⇧' : 'Shift';
  if (key === 'Alt') return isApple ? '⌥' : 'Alt';
  if (key === 'Enter') return isApple ? '↩' : 'Enter';
  return key;
}

export const SHORTCUTS: ShortcutDef[] = [
  { id: 'palette', keys: ['Mod', 'K'], description: 'Open the command palette', scope: 'Global' },
  { id: 'sidebar', keys: ['Mod', 'B'], description: 'Collapse or expand the sidebar', scope: 'Global' },
  { id: 'developer', keys: ['Mod', '.'], description: 'Switch between Simple and Developer mode', scope: 'Global' },
  { id: 'help', keys: ['?'], description: 'Show keyboard shortcuts', scope: 'Global' },
  ...DESTINATIONS.map<ShortcutDef>((d) => ({
    id: `go-${d.id}`,
    keys: ['G', d.key.toUpperCase()],
    description: `Go to ${d.label}`,
    scope: 'Navigation',
  })),
  { id: 'create-submit', keys: ['Mod', 'Enter'], description: 'Draft or continue to the next step', scope: 'Create' },
  { id: 'run-submit', keys: ['Mod', 'Enter'], description: 'Send the message or start the run', scope: 'Run and Test Lab' },
  { id: 'pipeline-undo', keys: ['Mod', 'Z'], description: 'Undo the last graph change', scope: 'Pipeline' },
  { id: 'pipeline-redo', keys: ['Mod', 'Shift', 'Z'], description: 'Redo', scope: 'Pipeline' },
  { id: 'pipeline-fit', keys: ['F'], description: 'Fit the graph to the screen', scope: 'Pipeline' },
  { id: 'pipeline-zoom', keys: ['+', '−'], description: 'Zoom in or out', scope: 'Pipeline' },
  { id: 'pipeline-delete', keys: ['Delete'], description: 'Remove the selected node or connection (or Backspace)', scope: 'Pipeline' },
  { id: 'pipeline-escape', keys: ['Esc'], description: 'Clear the selection', scope: 'Pipeline' },
  { id: 'pipeline-nudge', keys: ['←', '↑', '→', '↓'], description: 'Move the focused node (hold Shift to move further)', scope: 'Pipeline' },
  { id: 'pipeline-inspect', keys: ['Enter'], description: 'Edit the focused node in the inspector', scope: 'Pipeline' },
];

export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export const hasMod = (e: KeyboardEvent) => (isApple ? e.metaKey : e.ctrlKey);

interface GlobalHandlers {
  palette: () => void;
  sidebar: () => void;
  developer: () => void;
  help: () => void;
  go: (destinationKey: string) => boolean;
  /** Two-key navigation enabled. */
  sequences: boolean;
}

/** Install the global shortcuts. Page shortcuts are handled by their pages. */
export function useGlobalShortcuts(handlers: GlobalHandlers): void {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    let pendingG = 0;
    const onKey = (e: KeyboardEvent) => {
      const h = ref.current;
      if (hasMod(e) && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key === 'k') {
          e.preventDefault();
          h.palette();
          return;
        }
        if (key === 'b' && !isTyping(e.target)) {
          e.preventDefault();
          h.sidebar();
          return;
        }
        if (key === '.') {
          e.preventDefault();
          h.developer();
          return;
        }
        return;
      }
      if (e.altKey || e.ctrlKey || e.metaKey || isTyping(e.target) || e.defaultPrevented) return;
      if (e.key === '?') {
        e.preventDefault();
        h.help();
        return;
      }
      if (!h.sequences) return;
      const now = Date.now();
      if (pendingG && now - pendingG < 1200) {
        pendingG = 0;
        if (h.go(e.key.toLowerCase())) e.preventDefault();
        return;
      }
      if (e.key === 'g') pendingG = now;
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
