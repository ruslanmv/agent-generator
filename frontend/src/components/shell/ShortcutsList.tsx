// The keyboard shortcut reference, used by the help dialog (?) and Settings → Shortcuts.

import { Dialog } from '@/components/ui/Dialog';
import { displayKey, SHORTCUTS, type ShortcutScope } from '@/lib/shortcuts';
import { tokens } from '@/styles/tokens';

const ORDER: ShortcutScope[] = ['Global', 'Navigation', 'Create', 'Pipeline', 'Run and Test Lab'];

export function ShortcutsList({ sequencesEnabled = true }: { sequencesEnabled?: boolean }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 20 }}>
      {ORDER.map((scope) => (
        <section key={scope}>
          <h3 className="ag-cap" style={{ margin: '0 0 8px' }}>
            {scope}
            {scope === 'Navigation' && !sequencesEnabled && ' (switched off)'}
          </h3>
          <dl style={{ margin: 0 }}>
            {SHORTCUTS.filter((s) => s.scope === scope).map((s) => (
              <div
                key={s.id}
                style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 0', borderBottom: `1px solid ${tokens.border}`, opacity: scope === 'Navigation' && !sequencesEnabled ? 0.5 : 1 }}
              >
                <dt style={{ flex: 1, fontSize: 13, color: tokens.ink2 }}>{s.description}</dt>
                <dd style={{ margin: 0, display: 'flex', gap: 3, alignItems: 'center' }}>
                  {s.keys.map((k, i) => (
                    <span key={`${k}${i}`} className="ag-row" style={{ gap: 3 }}>
                      {scope === 'Navigation' && i === 1 && <span className="ag-small">then</span>}
                      <kbd>{displayKey(k)}</kbd>
                    </span>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

export function ShortcutsDialog({ onClose, sequencesEnabled }: { onClose: () => void; sequencesEnabled: boolean }) {
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose} width={760}>
      <ShortcutsList sequencesEnabled={sequencesEnabled} />
    </Dialog>
  );
}
