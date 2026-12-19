// Copy text to the clipboard, and say so. Rendered only where the browser offers the
// clipboard API (secure pages); elsewhere the text can still be selected by hand.

import { useEffect, useState } from 'react';
import { Icon } from '@/components/icons/Icon';

function canCopy(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.clipboard?.writeText);
}

export function CopyButton({ text, label = 'Copy', className = 'ag-copy-btn' }: { text: string; label?: string; className?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), 2000);
    return () => window.clearTimeout(timer);
  }, [state]);
  if (!canCopy()) return null;
  return (
    <button
      type="button"
      className={className}
      aria-label={state === 'copied' ? 'Copied' : label}
      title={label}
      onClick={() => {
        navigator.clipboard.writeText(text).then(
          () => setState('copied'),
          () => setState('failed'),
        );
      }}
    >
      <Icon name={state === 'copied' ? 'check' : 'copy'} size={14} />
      <span aria-live="polite">{state === 'copied' ? 'Copied' : state === 'failed' ? "Couldn't copy" : ''}</span>
    </button>
  );
}
