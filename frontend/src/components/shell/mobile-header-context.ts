// Shared state behind the phone top bar's slots (see MobileHeader.tsx).

import { createContext, useCallback, useContext } from 'react';

export type MobileHeaderSlotName = 'title' | 'action';

export interface MobileHeaderValue {
  targets: Record<MobileHeaderSlotName, HTMLElement | null>;
  claims: Record<MobileHeaderSlotName, number>;
  claim: (slot: MobileHeaderSlotName) => () => void;
  setTarget: (slot: MobileHeaderSlotName, el: HTMLElement | null) => void;
}

export const MobileHeaderContext = createContext<MobileHeaderValue | null>(null);

/** For the top bar: where a slot renders, and whether a page has filled it. */
export function useMobileHeaderTarget(slot: MobileHeaderSlotName) {
  const ctx = useContext(MobileHeaderContext);
  const setTarget = ctx?.setTarget;
  const ref = useCallback((el: HTMLElement | null) => setTarget?.(slot, el), [setTarget, slot]);
  return { ref, claimed: (ctx?.claims[slot] ?? 0) > 0 };
}
