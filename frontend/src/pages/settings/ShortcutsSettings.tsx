// Keyboard shortcuts: the reference list, the switch for two-key navigation on this device
// and the account-wide default for devices that have never chosen.

import { ShortcutsList } from '@/components/shell/ShortcutsList';
import { Toggle } from '@/components/primitives/Toggle';
import { InlineError } from '@/components/ui/feedback';
import { Panel } from '@/components/ui/layout';
import { isDesktop } from '@/lib/platform';
import { usePrefs } from '@/lib/prefs';
import { displayKey } from '@/lib/shortcuts';
import { PreferencesGate } from './common';
import { useSavePreferences } from './useSavePreferences';

export function ShortcutsSettings() {
  const { shortcuts, setShortcuts } = usePrefs();
  const { update, saving, error } = useSavePreferences();
  const mod = displayKey('Mod');
  return (
    <div className="ag-stack" style={{ gap: 20, maxWidth: 900 }}>
      <Panel title="Navigation shortcuts">
        <div className="ag-stack" style={{ gap: 16 }}>
          <label className="ag-row" style={{ gap: 10, fontSize: 13, cursor: 'pointer', alignItems: 'flex-start' }}>
            <Toggle checked={shortcuts} onChange={setShortcuts} label="Two-key navigation on this device" />
            <span>
              <span style={{ fontWeight: 500 }}>Two-key navigation on this device</span>
              <span className="ag-small" style={{ display: 'block' }}>
                Press G, then a letter, to jump to a page. Turn this off if it conflicts with your screen reader or browser extensions.
                Shortcuts with Ctrl/⌘ always work and never fire while you type in a field.
              </span>
            </span>
          </label>
          <PreferencesGate>
            {(account) => (
              <label className="ag-row" style={{ gap: 10, fontSize: 13, cursor: 'pointer', alignItems: 'flex-start' }}>
                <Toggle
                  checked={account.shortcuts.sequences}
                  disabled={saving}
                  onChange={(sequences) => void update((p) => ({ ...p, shortcuts: { sequences } }))}
                  label="Two-key navigation on new devices"
                />
                <span>
                  <span style={{ fontWeight: 500 }}>Two-key navigation on new devices</span>
                  <span className="ag-small" style={{ display: 'block' }}>
                    Saved to your account. Used the first time you sign in on a device; each device then keeps its own setting.
                  </span>
                </span>
              </label>
            )}
          </PreferencesGate>
          <InlineError error={error} />
        </div>
      </Panel>
      {isDesktop() && (
        <Panel title="Desktop app menu">
          <div className="ag-small">
            The File menu also has New project ({mod}+N), Open project ({mod}+O) and Settings ({mod}+,).
          </div>
        </Panel>
      )}
      <Panel title="All shortcuts">
        <ShortcutsList sequencesEnabled={shortcuts} />
      </Panel>
    </div>
  );
}
