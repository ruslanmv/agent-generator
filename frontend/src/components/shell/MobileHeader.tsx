// The phone top bar has two places a page can fill: the title (an agent's name, which opens
// its menu) and the action on the right ("New conversation" in a chat). A page renders
// <MobileHeaderSlot>, which is portalled into the bar; the bar shows its own default only
// while no page claims the slot. On wider screens the bar is hidden, and so is the content.

import { useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MobileHeaderContext, type MobileHeaderSlotName, type MobileHeaderValue } from './mobile-header-context';

export function MobileHeaderProvider({ children }: { children: ReactNode }) {
  const [targets, setTargets] = useState<MobileHeaderValue['targets']>({ title: null, action: null });
  const [claims, setClaims] = useState<MobileHeaderValue['claims']>({ title: 0, action: 0 });
  const claim = useCallback((slot: MobileHeaderSlotName) => {
    setClaims((c) => ({ ...c, [slot]: c[slot] + 1 }));
    return () => setClaims((c) => ({ ...c, [slot]: c[slot] - 1 }));
  }, []);
  const setTarget = useCallback(
    (slot: MobileHeaderSlotName, el: HTMLElement | null) => setTargets((t) => (t[slot] === el ? t : { ...t, [slot]: el })),
    [],
  );
  const value = useMemo(() => ({ targets, claims, claim, setTarget }), [targets, claims, claim, setTarget]);
  return <MobileHeaderContext.Provider value={value}>{children}</MobileHeaderContext.Provider>;
}

/** Content for the phone top bar's title or action. */
export function MobileHeaderSlot({ slot, children }: { slot: MobileHeaderSlotName; children: ReactNode }) {
  const ctx = useContext(MobileHeaderContext);
  const claim = ctx?.claim;
  useLayoutEffect(() => claim?.(slot), [claim, slot]);
  const target = ctx?.targets[slot];
  return target ? createPortal(children, target) : null;
}
