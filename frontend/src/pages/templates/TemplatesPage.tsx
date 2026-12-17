// Starter templates: tested, ready-made agents. Shows what each one needs before it runs.
// When the server is connected to MatrixHub, its catalogue is listed too (read-only).

import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { agents, platform } from '@/api/endpoints';
import type { Template } from '@/api/types';
import { ModelPicker, type ModelChoice } from '@/components/ModelPicker';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { Dialog } from '@/components/ui/Dialog';
import { EmptyState, ErrorState, InlineError, Loading } from '@/components/ui/feedback';
import { Field } from '@/components/ui/forms';
import { Page, PageHeader, Tabs } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { useCapabilities } from '@/lib/session';
import { useAction, useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';

export function TemplatesPage() {
  const capabilities = useCapabilities();
  const [tab, setTab] = useState<'starter' | 'hub'>('starter');
  return (
    <Page>
      <PageHeader title="Templates" subtitle="Ready-made agents. Pick one, choose a model, and it is yours to change." />
      {capabilities.marketplace_available && (
        <div style={{ marginBottom: 20 }}>
          <Tabs value={tab} onChange={setTab} items={[{ id: 'starter', label: 'Starter templates' }, { id: 'hub', label: 'MatrixHub' }]} />
        </div>
      )}
      {tab === 'starter' ? <Starter /> : <Hub />}
    </Page>
  );
}

function Starter() {
  const list = useAsync(() => platform.templates(), []);
  const [chosen, setChosen] = useState<Template | null>(null);
  if (list.loading) return <Loading />;
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} />;
  if (!list.data?.length) return <EmptyState title="No templates on this server" />;
  return (
    <>
      <div className="ag-cards">
        {list.data.map((t) => (
          <div key={t.id} className="ag-card">
            <div className="ag-row" style={{ justifyContent: 'space-between' }}>
              <span className="ag-h4" style={{ fontSize: 15 }}>{t.name}</span>
              <Pill>{t.category}</Pill>
            </div>
            <div className="ag-body" style={{ fontSize: 13 }}>{t.summary}</div>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: tokens.ink3, lineHeight: 1.6 }}>
              {t.capabilities.slice(0, 4).map((c) => <li key={c}>{c}</li>)}
            </ul>
            <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
              {t.requires.knowledge && <Pill>your documents</Pill>}
              {t.requires.network && <Pill>internet</Pill>}
              {t.requires.external_write && <Pill variant="warn">asks before acting</Pill>}
              {t.requires.credentials.map((c) => <Pill key={c}>needs {c}</Pill>)}
            </div>
            <div style={{ flex: 1 }} />
            <div className="ag-small"><b>Try:</b> “{t.example_inputs[0]}”</div>
            <Button size="sm" variant="primary" onClick={() => setChosen(t)}>
              Use this template <Icon name="arrow" size={12} />
            </Button>
          </div>
        ))}
      </div>
      {chosen && <UseTemplate template={chosen} onClose={() => setChosen(null)} />}
    </>
  );
}

function UseTemplate({ template, onClose }: { template: Template; onClose: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [name, setName] = useState(template.name);
  const [choice, setChoice] = useState<ModelChoice>({ connectionId: '', model: '' });
  const onChoice = useCallback((c: ModelChoice) => setChoice(c), []);
  const create = useAction(async () => {
    const agent = await agents.create({
      template_id: template.id,
      name: name.trim() || null,
      connection_id: choice.connectionId || null,
      model: choice.model || null,
    });
    toast('Agent created');
    navigate(`/agents/${agent.id}`);
  });
  return (
    <Dialog
      title={`Use “${template.name}”`}
      onClose={onClose}
      width={620}
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={onClose} disabled={create.busy}>Cancel</Button>
          <Button size="sm" variant="primary" onClick={() => void create.run()} disabled={create.busy || !name.trim() || !choice.model}>
            {create.busy ? 'Creating…' : 'Create agent'}
          </Button>
        </>
      }
    >
      <div className="ag-stack">
        <Field label="Name" htmlFor="tpl-name">
          <Input id="tpl-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </Field>
        <ModelPicker value={choice} onChange={onChoice} />
        {template.setup.length > 0 && (
          <div>
            <div className="ag-cap" style={{ marginBottom: 4 }}>After creating it</div>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: tokens.ink2, lineHeight: 1.6 }}>
              {template.setup.map((s) => <li key={s}>{s}</li>)}
            </ul>
          </div>
        )}
        <div className="ag-small">Expected result: {template.expected_output}</div>
        <InlineError error={create.error} />
      </div>
    </Dialog>
  );
}

function Hub() {
  const [query, setQuery] = useState('');
  const list = useAsync(() => platform.marketplace(query.trim() || undefined), [query]);
  return (
    <div className="ag-stack">
      <div style={{ maxWidth: 360 }}>
        <Input aria-label="Search MatrixHub" placeholder="Search MatrixHub" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {list.loading && <Loading />}
      {list.error && <ErrorState error={list.error} onRetry={list.reload} />}
      {list.data?.length === 0 && <EmptyState title="Nothing found on MatrixHub" />}
      {list.data && list.data.length > 0 && (
        <div className="ag-cards">
          {list.data.map((item) => (
            <div key={item.id} className="ag-card">
              <span className="ag-h4">{item.name}</span>
              <div className="ag-small">{item.description}</div>
              <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                <Pill>{item.framework}</Pill>
                {item.author && <Pill>by {item.author}</Pill>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
