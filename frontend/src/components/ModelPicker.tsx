// Choose a model connection and a model. Lists the user's real connections (and the
// operator's managed models, when offered). Model ids come from the endpoint itself; when
// it does not list them, the user types the id.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { providers } from '@/api/endpoints';
import type { Connection } from '@/api/types';
import { Input } from '@/components/primitives/Input';
import { InlineError, Loading } from '@/components/ui/feedback';
import { Field, Select } from '@/components/ui/forms';
import { connectionLabel } from '@/lib/format';
import { useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';

export interface ModelChoice {
  connectionId: string;
  model: string;
  explicitNone?: boolean;
}

export function ModelPicker({
  value,
  onChange,
  allowNone = false,
  preferOllaBridge = false,
  noneLabel = 'No model (draft from keywords)',
}: {
  value: ModelChoice;
  onChange: (choice: ModelChoice) => void;
  allowNone?: boolean;
  preferOllaBridge?: boolean;
  noneLabel?: string;
}) {
  const list = useAsync(() => providers.list(), []);
  const connections = useMemo(() => [...(list.data?.connections ?? [])].sort((a, b) => Number(b.kind === 'ollabridge') - Number(a.kind === 'ollabridge')), [list.data]);
  const choseDefault = useRef(false);
  const selected = connections.find((c) => c.id === value.connectionId);

  // Prefer an actual paired OllaBridge connection, never an invented model.
  // Do not change an existing selection or re-select after the user picks none.
  useEffect(() => {
    if (!list.data || choseDefault.current) return;
    choseDefault.current = true;
    if (value.connectionId || value.explicitNone) return;
    const preferred = connections.find((c) => c.kind === 'ollabridge');
    const first = allowNone && !preferOllaBridge ? undefined : preferred ?? (allowNone ? undefined : connections[0]);
    if (first) onChange({ connectionId: first.id, model: first.default_model ?? first.models?.[0] ?? '' });
  }, [list.data, connections, value.connectionId, value.explicitNone, allowNone, preferOllaBridge, onChange]);

  if (list.loading) return <Loading label="Loading model connections…" padded={false} />;
  if (list.error) return <InlineError error={list.error} />;

  if (!connections.length) {
    return (
      <div style={{ border: `1px dashed ${tokens.borderStrong}`, padding: 14, fontSize: 13, color: tokens.ink3 }}>
        No model connection yet.{' '}
        <Link to="/settings" style={{ color: tokens.accent }}>
          Connect OllaBridge in Settings
        </Link>{' '}
        — or choose another compatible model connection.
        {allowNone && ' You can also continue without a model; the draft is then made from keywords.'}
      </div>
    );
  }

  return (
    // Side by side where both fit at 180 px or more; stacked on a phone.
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 12 }}>
      <Field label="Connection" htmlFor="mp-connection">
        <Select
          id="mp-connection"
          value={value.connectionId}
          onChange={(e) => {
            const next = connections.find((c) => c.id === e.target.value);
            onChange({ connectionId: e.target.value, model: next?.default_model ?? next?.models?.[0] ?? '', explicitNone: !e.target.value });
          }}
        >
          {allowNone && <option value="">{noneLabel}</option>}
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {connectionLabel(c)}{c.kind === 'ollabridge' ? ' · preferred' : ''}
            </option>
          ))}
        </Select>
      </Field>
      {selected ? (
        <ModelField key={selected.id} connection={selected} model={value.model} onModel={(model) => onChange({ ...value, model })} />
      ) : (
        <div />
      )}
    </div>
  );
}

function ModelField({ connection, model, onModel }: { connection: Connection; model: string; onModel: (m: string) => void }) {
  const [typed, setTyped] = useState(false);
  const models = useAsync(
    () => (connection.kind === 'managed' ? Promise.resolve({ models: connection.models ?? [] }) : providers.models(connection.id)),
    [connection.id],
  );
  const options = useMemo(() => models.data?.models ?? [], [models.data]);

  useEffect(() => {
    if (!model && options.length) onModel(options[0]);
  }, [model, options, onModel]);

  const listed = options.length > 0 && !typed;
  return (
    <Field
      label="Model"
      htmlFor="mp-model"
      hint={
        models.error
          ? 'This endpoint did not list its models — type the model id.'
          : listed
            ? (
              <button
                type="button"
                onClick={() => setTyped(true)}
                style={{ background: 'none', border: 'none', padding: 0, color: tokens.accent, cursor: 'pointer', fontSize: 12 }}
              >
                Type a model id instead
              </button>
            )
            : undefined
      }
    >
      {models.loading ? (
        <Loading label="Asking the endpoint for its models…" padded={false} />
      ) : listed ? (
        <Select id="mp-model" value={model} onChange={(e) => onModel(e.target.value)}>
          {!options.includes(model) && model && <option value={model}>{model}</option>}
          {options.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </Select>
      ) : (
        <Input id="mp-model" value={model} placeholder="e.g. gpt-4o-mini or qwen2.5:3b" onChange={(e) => onModel(e.target.value)} />
      )}
    </Field>
  );
}
