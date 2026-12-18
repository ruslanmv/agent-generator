// Step 3: tools from the reviewed catalogue, documents (knowledge) and conversation memory.

import type { CatalogTool, Spec } from '@/api/types';
import { Input } from '@/components/primitives/Input';
import { Toggle } from '@/components/primitives/Toggle';
import { ToolsEditor } from '@/components/spec/SpecEditor';
import { Field } from '@/components/ui/forms';
import { Panel } from '@/components/ui/layout';
import { knowledgeOf, patch } from '@/lib/spec-edit';

const clamp = (value: string, min: number, max: number, fallback: number) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

export function ToolsStep({ spec, onChange, catalog }: { spec: Spec; onChange: (spec: Spec) => void; catalog: CatalogTool[] }) {
  const knowledge = knowledgeOf(spec);
  const memory = { conversation: true, max_turns: 20, ...spec.memory };
  return (
    <div className="ag-stack" style={{ gap: 20 }}>
      <ToolsEditor spec={spec} onChange={onChange} catalog={catalog} />

      {knowledge.enabled && (
        <Panel title="Documents">
          <Field label="Passages per search" htmlFor="knowledge-top-k" hint="How many passages from your documents each search returns (1–20).">
            <Input
              id="knowledge-top-k"
              type="number"
              min={1}
              max={20}
              value={knowledge.top_k}
              onChange={(e) => onChange(patch(spec, 'knowledge', { ...knowledge, top_k: clamp(e.target.value, 1, 20, 4) }))}
              style={{ maxWidth: 160 }}
            />
          </Field>
        </Panel>
      )}

      <Panel title="Memory">
        <div className="ag-stack">
          <label className="ag-row" style={{ gap: 12, alignItems: 'flex-start', cursor: 'pointer' }}>
            <Toggle
              checked={memory.conversation}
              onChange={(on) => onChange(patch(spec, 'memory', { ...memory, conversation: on }))}
              label="Remember earlier messages in a conversation"
            />
            <span>
              <span style={{ fontSize: 14, fontWeight: 500 }}>Remember earlier messages in a conversation</span>
              <span className="ag-small" style={{ display: 'block' }}>
                Prior turns of the same conversation are sent to the model. Nothing is remembered between conversations.
              </span>
            </span>
          </label>
          {memory.conversation && (
            <Field label="Turns kept" htmlFor="memory-turns" hint="Older turns are dropped (0–200).">
              <Input
                id="memory-turns"
                type="number"
                min={0}
                max={200}
                value={memory.max_turns}
                onChange={(e) => onChange(patch(spec, 'memory', { ...memory, max_turns: clamp(e.target.value, 0, 200, 20) }))}
                style={{ maxWidth: 160 }}
              />
            </Field>
          )}
        </div>
      </Panel>
    </div>
  );
}
