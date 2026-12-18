// Step 4: what the agent may do, when it must ask, and how far a run may go.
//
// Network and external-write permissions are derived from the chosen tools (least
// privilege) and shown read-only; the runtime enforces them, not the model.

import type { CatalogTool, Spec } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { Toggle } from '@/components/primitives/Toggle';
import { Notice } from '@/components/ui/feedback';
import { Field } from '@/components/ui/forms';
import { Panel } from '@/components/ui/layout';
import { catalogEntry, limitsOf, llmOf, needsApproval, patch, permissionsOf, setApproval } from '@/lib/spec-edit';

const clampInt = (value: string, min: number, max: number, fallback: number) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

export function SafetyStep({
  spec,
  onChange,
  catalog,
  onEditTools,
}: {
  spec: Spec;
  onChange: (spec: Spec) => void;
  catalog: CatalogTool[];
  onEditTools: () => void;
}) {
  const permissions = permissionsOf(spec);
  const limits = limitsOf(spec);
  const llm = llmOf(spec);
  const tools = spec.tools ?? [];
  const supervised = tools.length > 0 && tools.every((t) => needsApproval(spec, t, catalogEntry(catalog, t)));
  const setSupervised = (on: boolean) => {
    let next = spec;
    for (const tool of tools) {
      if (catalogEntry(catalog, tool)?.requires_approval) continue; // always asks
      next = setApproval(next, tool.id, on);
    }
    onChange(next);
  };

  return (
    <div className="ag-stack" style={{ gap: 20 }}>
      <Panel title="What this agent may do">
        <div className="ag-stack">
          <ul style={{ margin: 0, paddingLeft: 0, listStyle: 'none' }} className="ag-stack">
            <PermissionRow on={permissions.network} label="Reach public websites" off="No internet access" note="Private and local addresses stay blocked." />
            <PermissionRow
              on={permissions.external_write}
              label="Send information to outside systems"
              off="No actions outside this app"
              note="Only through tools that always ask for your approval first."
            />
            <PermissionRow on={Boolean(spec.knowledge?.enabled)} label="Read the documents you upload" off="No access to documents" />
          </ul>
          <div className="ag-small">
            These follow from the tools you chose and are enforced by the runtime.{' '}
            <button type="button" className="ag-link" onClick={onEditTools} style={{ background: 'none', border: 'none', padding: 0, color: 'inherit', textDecoration: 'underline', cursor: 'pointer', font: 'inherit' }}>
              Change tools
            </button>
          </div>
        </div>
      </Panel>

      <Panel title="Approvals">
        {tools.length === 0 ? (
          <div className="ag-small">This agent uses no tools, so there is nothing to approve.</div>
        ) : (
          <div className="ag-stack">
            <label className="ag-row" style={{ gap: 12, alignItems: 'flex-start', cursor: 'pointer' }}>
              <Toggle checked={supervised} onChange={setSupervised} label="Ask before every tool use" />
              <span>
                <span style={{ fontSize: 14, fontWeight: 500 }}>Ask before every tool use</span>
                <span className="ag-small" style={{ display: 'block' }}>
                  The run pauses until you approve or reject each tool call.
                </span>
              </span>
            </label>
            <ul style={{ margin: 0, paddingLeft: 0, listStyle: 'none' }} className="ag-stack">
              {tools.map((tool) => {
                const entry = catalogEntry(catalog, tool);
                const asks = needsApproval(spec, tool, entry);
                return (
                  <li key={tool.id} className="ag-row" style={{ gap: 8, fontSize: 13 }}>
                    <span style={{ flex: 1 }}>{entry?.title ?? tool.template}</span>
                    {entry?.requires_approval ? (
                      <Pill variant="warn">
                        <Icon name="lock" size={10} /> always asks
                      </Pill>
                    ) : asks ? (
                      <Pill variant="accent">asks first</Pill>
                    ) : (
                      <Pill>runs without asking</Pill>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </Panel>

      <Panel title="Limits per run">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 12 }}>
          <Field label="Model turns per step" htmlFor="limit-steps" hint="1–50">
            <Input id="limit-steps" type="number" min={1} max={50} value={limits.max_steps} onChange={(e) => onChange(patch(spec, 'limits', { ...limits, max_steps: clampInt(e.target.value, 1, 50, 8) }))} />
          </Field>
          <Field label="Tool calls per run" htmlFor="limit-tools" hint="0–200">
            <Input id="limit-tools" type="number" min={0} max={200} value={limits.max_tool_calls} onChange={(e) => onChange(patch(spec, 'limits', { ...limits, max_tool_calls: clampInt(e.target.value, 0, 200, 16) }))} />
          </Field>
          <Field label="Time limit (seconds)" htmlFor="limit-time" hint="5–3600">
            <Input id="limit-time" type="number" min={5} max={3600} value={limits.timeout_seconds} onChange={(e) => onChange(patch(spec, 'limits', { ...limits, timeout_seconds: clampInt(e.target.value, 5, 3600, 300) }))} />
          </Field>
        </div>
      </Panel>

      <Panel title="Model settings">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 12 }}>
          <Field label="Temperature" htmlFor="llm-temperature" hint="0 is the most predictable (0–2).">
            <Input
              id="llm-temperature"
              type="number"
              min={0}
              max={2}
              step={0.1}
              value={llm.temperature}
              onChange={(e) => {
                const n = Number(e.target.value);
                onChange(patch(spec, 'llm', { ...llm, temperature: Number.isFinite(n) ? Math.min(2, Math.max(0, n)) : 0 }));
              }}
            />
          </Field>
          <Field label="Max tokens per reply" htmlFor="llm-max-tokens" hint="16–32768">
            <Input id="llm-max-tokens" type="number" min={16} max={32768} value={llm.max_tokens} onChange={(e) => onChange(patch(spec, 'llm', { ...llm, max_tokens: clampInt(e.target.value, 16, 32768, 1024) }))} />
          </Field>
        </div>
      </Panel>

      {(permissions.network || permissions.external_write) && limits.max_tool_calls > 50 && (
        <Notice tone="warn" title="High tool budget">
          This agent can reach outside systems and may make up to {limits.max_tool_calls} tool calls per run. Consider a lower limit.
        </Notice>
      )}
    </div>
  );
}

function PermissionRow({ on, label, off, note }: { on: boolean; label: string; off: string; note?: string }) {
  return (
    <li className="ag-row" style={{ gap: 10, alignItems: 'flex-start' }}>
      <Pill variant={on ? 'warn' : 'ok'}>{on ? 'allowed' : 'off'}</Pill>
      <span style={{ fontSize: 14 }}>
        {on ? label : off}
        {on && note && <span className="ag-small" style={{ display: 'block' }}>{note}</span>}
      </span>
    </li>
  );
}
