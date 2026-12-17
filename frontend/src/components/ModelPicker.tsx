// Choose a model connection and a model. Lists the user's real connections (and the
// operator's managed models, when offered). Model ids come from the endpoint itself; when
// it does not list them, the user types the id.

import { useEffect, useMemo, useState } from 'react';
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
}

export function ModelPicker({
  value,
  onChange,
  allowNone = false,
  noneLabel = 'No model (draft from keywords)',
}: {
  value: ModelChoice;
  onChange: (choice: ModelChoice) => void;
  allowNone?: boolean;
  noneLabel?: string;
}) {
  const list = useAsync(() => providers.list(), []);
  const connections = list.data?.connections ?? [];
  const selected = connections.find((c) => c.id === value.connectionId);

  // Pick the first connection by default (unless "none" is allowed and nothing was chosen).
  useEffect(() => {
    if (!list.data || value.connectionId || allowNone) return;
    const first = list.data.connections[0];
    if (first) onChange({ connectionId: first.id, model: first.default_model ?? first.models?.[0] ?? '' });
  }, [list.data, value.connectionId, allowNone, onChange]);

  if (list.loading) return <Loading label="Loading model connections…" padded={false} />;
  if (list.error) return <InlineError error={list.error} />;

  if (!connections.length) {
    return (
      <div style={{ border: `1px dashed ${tokens.borderStrong}`, padding: 14, fontSize: 13, color: tokens.ink3 }}>
        No model connection yet.{' '}
        <Link to="/settings" style={{ color: tokens.accent }}>
          Add one in Settings
        </Link>{' '}
        — your own API key, a local model (Ollama), or OllaBridge.
        {allowNone && ' You can also continue without a model; the draft is then made from keywords.'}
      </div>
    );
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 12 }}>
      <Field label="Connection" htmlFor="mp-connection">
        <Select
          id="mp-connection"
          value={value.connectionId}
          onChange={(e) => {
            const next = connections.find((c) => c.id === e.target.value);
            onChange({ connectionId: e.target.value, model: next?.default_model ?? next?.models?.[0] ?? '' });
          }}
        >
          {allowNone && <option value="">{noneLabel}</option>}
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {connectionLabel(c)}
            </option>
          ))}
        </Select>
      </Field>
      {selected ? (
        <ModelField connection={selected} model={value.model} onModel={(model) => onChange({ ...value, model })} />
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
