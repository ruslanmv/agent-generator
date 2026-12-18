// Step 1: framework, orchestration pattern and generation options.
//
// The catalogue comes from the server and says what really happens with each framework:
// runs here, generated for export only, or not available in this release (shown, never
// selectable). Patterns rewrite the task dependencies, which is what the runtime executes.

import type { FrameworkCatalogue, FrameworkEntry } from '@/api/studio';
import type { Spec } from '@/api/types';
import { Pill } from '@/components/primitives/Pill';
import { Toggle } from '@/components/primitives/Toggle';
import { ErrorState, Loading, Notice } from '@/components/ui/feedback';
import { Field, Segmented, Select } from '@/components/ui/forms';
import { Panel } from '@/components/ui/layout';
import { applyPattern, detectPattern, patternBlocker, setDeploymentTarget, setFramework, setMcpWrapper, type PatternId } from '@/lib/spec-structure';
import type { AsyncState } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';
import { CLOUD_LABELS } from './draft';

const MODE_LABELS: Record<string, string> = { code_only: 'Code', yaml_only: 'YAML', code_and_yaml: 'Code + YAML' };

const PHILOSOPHY: Record<string, string> = {
  graph: 'Graph',
  pipeline: 'Pipeline',
  brainstorm: 'Conversational',
  data: 'Data-centric',
  declarative: 'Declarative',
};

export function SupportPill({ entry }: { entry: FrameworkEntry }) {
  if (entry.support === 'run') return <Pill variant="ok">Runs here</Pill>;
  if (entry.support === 'export') return <Pill>Export only</Pill>;
  return <Pill variant="warn">Not available</Pill>;
}

export function FrameworkStep({
  spec,
  onChange,
  catalogue,
  developer,
}: {
  spec: Spec;
  onChange: (spec: Spec) => void;
  catalogue: AsyncState<FrameworkCatalogue>;
  developer: boolean;
}) {
  if (catalogue.loading && !catalogue.data) return <Loading label="Loading frameworks…" />;
  if (!catalogue.data) {
    return <ErrorState title="Couldn't load the framework list" error={catalogue.error} onRetry={catalogue.reload} />;
  }
  const { frameworks, patterns } = catalogue.data;
  const selected = frameworks.find((f) => f.spec_id === spec.framework);
  const groups: { title: string; items: FrameworkEntry[] }[] = [
    { title: 'Runs here', items: frameworks.filter((f) => f.support === 'run') },
    { title: 'Generated for export', items: frameworks.filter((f) => f.support === 'export') },
    { title: 'Not available in this release', items: frameworks.filter((f) => f.support === 'unavailable') },
  ];
  const current = detectPattern(spec);

  return (
    <div className="ag-stack" style={{ gap: 20 }}>
      <Panel title="Framework">
        <div className="ag-stack" style={{ gap: 18 }}>
          {groups.map(
            (group) =>
              group.items.length > 0 && (
                <div key={group.title}>
                  <h3 className="ag-wizard-group">{group.title}</h3>
                  <div className="ag-wizard-grid" role="radiogroup" aria-label={group.title}>
                    {group.items.map((entry) => (
                      <FrameworkCard
                        key={entry.id}
                        entry={entry}
                        checked={entry.spec_id === spec.framework}
                        onSelect={() => onChange(setFramework(spec, entry))}
                      />
                    ))}
                  </div>
                </div>
              ),
          )}
          {selected?.support === 'export' && (
            <Notice tone="warn" title={`${selected.name} agents are generated for export`}>
              You can download and deploy the project, but it cannot be run or tested on this server. Choose{' '}
              {frameworks.find((f) => f.support === 'run')?.name ?? 'a runnable framework'} to run it here.
            </Notice>
          )}
        </div>
      </Panel>

      <Panel title="How the steps work together">
        <div className="ag-stack">
          <div className="ag-wizard-grid" role="radiogroup" aria-label="Orchestration pattern">
            {patterns.map((pattern) => {
              const id = pattern.id as PatternId;
              const blocker = pattern.available ? patternBlocker(spec, id) : pattern.reason ?? 'Not available.';
              const checked = current === pattern.id;
              return (
                <button
                  key={pattern.id}
                  type="button"
                  className="ag-card"
                  role="radio"
                  aria-checked={checked}
                  disabled={!pattern.available || (Boolean(blocker) && !checked)}
                  onClick={() => onChange(applyPattern(spec, id))}
                >
                  <span className="ag-row" style={{ justifyContent: 'space-between', gap: 8 }}>
                    <span className="ag-h4">{pattern.name}</span>
                    {!pattern.available && <Pill variant="warn">Not available</Pill>}
                  </span>
                  <span className="ag-small">{pattern.summary}</span>
                  {blocker && !checked && <span className="ag-small" style={{ color: tokens.ink3 }}>{blocker}</span>}
                </button>
              );
            })}
          </div>
          {current === 'custom' && (
            <Notice title="Custom structure">
              The steps follow their own dependencies. Change them in Agents &amp; tasks, or pick a pattern above to rewrite them.
            </Notice>
          )}
        </div>
      </Panel>

      {selected && <GenerationOptions spec={spec} onChange={onChange} entry={selected} developer={developer} />}
    </div>
  );
}

function FrameworkCard({ entry, checked, onSelect }: { entry: FrameworkEntry; checked: boolean; onSelect: () => void }) {
  const unavailable = entry.support === 'unavailable';
  return (
    <button
      type="button"
      className="ag-card"
      role="radio"
      aria-checked={checked}
      aria-describedby={`fw-reason-${entry.id}`}
      disabled={unavailable}
      onClick={onSelect}
    >
      <span className="ag-row" style={{ justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
        <span>
          <span className="ag-h4" style={{ display: 'block' }}>{entry.name}</span>
          <span className="ag-small">
            {entry.vendor} · {PHILOSOPHY[entry.philosophy] ?? entry.philosophy}
          </span>
        </span>
        <SupportPill entry={entry} />
      </span>
      <span style={{ fontSize: 13, color: tokens.ink2 }}>{entry.summary}</span>
      <span className="ag-small">
        <strong style={{ fontWeight: 600 }}>Watch for:</strong> {entry.risk}
      </span>
      <span id={`fw-reason-${entry.id}`} className="ag-small" style={{ color: tokens.ink3 }}>
        {entry.reason ?? ''}
      </span>
    </button>
  );
}

function GenerationOptions({
  spec,
  onChange,
  entry,
  developer,
}: {
  spec: Spec;
  onChange: (spec: Spec) => void;
  entry: FrameworkEntry;
  developer: boolean;
}) {
  const mode = spec.artifact_mode ?? 'code_only';
  const target = spec.metadata?.deployment_target ?? '';
  const modes = entry.artifact_modes ?? [];
  const clouds = entry.clouds ?? [];
  return (
    <Panel title="Generation options">
      <details open={developer || undefined}>
        <summary style={{ cursor: 'pointer', fontSize: 14, color: tokens.ink2 }}>
          Artifact format, deployment target{entry.mcp_wrapper ? ' and MCP wrapper' : ''}
        </summary>
        <div className="ag-stack" style={{ marginTop: 14 }}>
          {modes.length > 1 ? (
            <Field label="Artifact format" hint="What the generated project contains.">
              <Segmented
                label="Artifact format"
                value={mode}
                onChange={(value) => onChange({ ...spec, artifact_mode: value as Spec['artifact_mode'] })}
                options={modes.map((m) => ({ id: m, label: MODE_LABELS[m] ?? m }))}
              />
            </Field>
          ) : (
            <div className="ag-small">
              Artifact format: {MODE_LABELS[modes[0] ?? mode] ?? mode} (the only format {entry.name} generates).
            </div>
          )}
          {clouds.length > 0 && (
            <Field
              label="Deployment target"
              htmlFor="deploy-target"
              hint={`${entry.cloud_note} Recorded in the specification only; nothing is deployed from here.`}
            >
              <Select id="deploy-target" value={target} onChange={(e) => onChange(setDeploymentTarget(spec, e.target.value))}>
                <option value="">Not set</option>
                {clouds.map((cloud) => (
                  <option key={cloud} value={cloud}>
                    {CLOUD_LABELS[cloud] ?? cloud}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {entry.mcp_wrapper && (
            <label className="ag-row" style={{ gap: 12, alignItems: 'flex-start', cursor: 'pointer' }}>
              <Toggle
                checked={Boolean(spec.runtime?.mcp_wrapper)}
                onChange={(on) => onChange(setMcpWrapper(spec, on))}
                label="Generate an MCP server wrapper"
              />
              <span>
                <span style={{ fontSize: 14, fontWeight: 500 }}>Generate an MCP server wrapper</span>
                <span className="ag-small" style={{ display: 'block' }}>
                  Adds a Model Context Protocol server to the exported project so MCP clients can call it.
                </span>
              </span>
            </label>
          )}
        </div>
      </details>
    </Panel>
  );
}
