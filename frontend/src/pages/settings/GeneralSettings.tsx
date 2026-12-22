// General: interface mode and appearance (kept on this device, applied immediately) and the
// account-wide start page and mode for new devices (saved to the account). None of these
// changes an agent or what the account may do.

import { useState } from 'react';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Toggle } from '@/components/primitives/Toggle';
import { InlineError } from '@/components/ui/feedback';
import { Segmented } from '@/components/ui/forms';
import { Panel } from '@/components/ui/layout';
import { onboardingHidden, setOnboardingHidden } from '@/lib/onboarding';
import { usePrefs, type Density, type ThemePref } from '@/lib/prefs';
import { useSession } from '@/lib/session';
import { ACCENTS } from '@/styles/tokens';
import { tokens } from '@/styles/tokens';
import { PreferencesGate, SettingRow } from './common';
import { useSavePreferences } from './useSavePreferences';

type Landing = 'auto' | 'projects' | 'create';
type Mode = 'simple' | 'developer';

export function GeneralSettings() {
  const prefs = usePrefs();
  const { update, saving, error } = useSavePreferences();
  return (
    <div className="ag-stack" style={{ gap: 20, maxWidth: 760 }}>
      <Panel title="Interface mode · this device">
        <div className="ag-stack" style={{ gap: 10 }}>
          <Segmented
            label="Interface mode"
            value={prefs.developer ? 'developer' : 'simple'}
            onChange={(v) => prefs.setDeveloper(v === 'developer')}
            options={[
              { id: 'simple', label: 'Simple' },
              { id: 'developer', label: 'Advanced' },
            ]}
          />
          <div className="ag-small">
            Simple mode explains agents in plain language and keeps the advanced tools one click away. Advanced mode shows every tool up
            front, plus specifications, ids and hashes, generated files, event traces and token counts. Both modes can reach every page;
            the mode never changes what you are allowed to do, or any setting.
          </div>
          <OnboardingToggle />
        </div>
      </Panel>

      <Panel title="On every device">
        <div className="ag-small" style={{ marginBottom: 14 }}>Saved to your account, so they follow you when you sign in elsewhere.</div>
        <PreferencesGate>
          {(account) => (
            <div className="ag-stack" style={{ gap: 18 }}>
              <SettingRow label="Start page" hint="Where the app opens when you go to its address.">
                <Segmented<Landing>
                  label="Start page"
                  value={account.ui.landing}
                  onChange={(landing) => void update((p) => ({ ...p, ui: { ...p.ui, landing } }))}
                  options={[
                    { id: 'auto', label: 'Automatic' },
                    { id: 'projects', label: 'My agents' },
                    { id: 'create', label: 'New agent' },
                  ]}
                />
                <div className="ag-small" style={{ marginTop: 6 }}>Automatic opens New agent until you have an agent, then My agents.</div>
              </SettingRow>
              <SettingRow label="Mode on new devices" hint="Used the first time you sign in on a device; after that each device keeps its own choice.">
                <Segmented<Mode>
                  label="Interface mode on new devices"
                  value={account.ui.default_developer_mode ? 'developer' : 'simple'}
                  onChange={(mode) => void update((p) => ({ ...p, ui: { ...p.ui, default_developer_mode: mode === 'developer' } }))}
                  options={[
                    { id: 'simple', label: 'Simple' },
                    { id: 'developer', label: 'Advanced' },
                  ]}
                />
              </SettingRow>
              <div className="ag-small" aria-live="polite">{saving ? 'Saving…' : ''}</div>
              <InlineError error={error} />
            </div>
          )}
        </PreferencesGate>
      </Panel>

      <Panel title="Appearance · this device">
        <div className="ag-stack" style={{ gap: 18 }}>
          <SettingRow label="Theme" hint="System follows your operating system's light or dark setting.">
            <Segmented<ThemePref>
              label="Theme"
              value={prefs.theme}
              onChange={prefs.setTheme}
              options={[
                { id: 'light', label: <><Icon name="sun" size={13} /> Light</> },
                { id: 'dark', label: <><Icon name="moon" size={13} /> Dark</> },
                { id: 'system', label: <><Icon name="monitor" size={13} /> System</> },
              ]}
            />
          </SettingRow>
          <SettingRow label="Accent colour">
            <div className="ag-row" role="radiogroup" aria-label="Accent colour" style={{ gap: 8, flexWrap: 'wrap' }}>
              {ACCENTS.map((a) => {
                const on = prefs.accent === a.id;
                return (
                  <button
                    key={a.id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    aria-label={a.label}
                    title={a.label}
                    onClick={() => prefs.setAccent(a.id)}
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: '50%',
                      cursor: 'pointer',
                      background: prefs.resolvedTheme === 'dark' ? a.dark : a.value,
                      border: `2px solid ${on ? tokens.ink : 'transparent'}`,
                      boxShadow: on ? `0 0 0 2px ${tokens.panel} inset` : 'none',
                    }}
                  />
                );
              })}
            </div>
          </SettingRow>
          <SettingRow label="Density" hint="Compact fits more on screen; comfortable is easier to read and tap.">
            <Segmented<Density>
              label="Density"
              value={prefs.density}
              onChange={prefs.setDensity}
              options={[
                { id: 'comfortable', label: 'Comfortable' },
                { id: 'compact', label: 'Compact' },
              ]}
            />
          </SettingRow>
          <SettingRow label="Sidebar">
            <label className="ag-row" style={{ gap: 10, fontSize: 13, cursor: 'pointer' }}>
              <Toggle checked={prefs.sidebarCollapsed} onChange={prefs.setSidebarCollapsed} label="Collapse the sidebar to icons" />
              Collapse to icons
            </label>
          </SettingRow>
          <SettingRow label="Language">
            <div className="ag-small">English. Other languages are not available in this release.</div>
          </SettingRow>
        </div>
      </Panel>
    </div>
  );
}

/** Show the getting-started checklist on My agents again after it was hidden. */
function OnboardingToggle() {
  const { user } = useSession();
  const [hidden, setHidden] = useState(() => onboardingHidden(user?.id));
  if (!user || !hidden) return null;
  return (
    <div className="ag-row ag-small" style={{ gap: 8, flexWrap: 'wrap' }}>
      The getting-started checklist is hidden.
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          setOnboardingHidden(user.id, false);
          setHidden(false);
        }}
      >
        Show it on My agents
      </Button>
    </div>
  );
}
