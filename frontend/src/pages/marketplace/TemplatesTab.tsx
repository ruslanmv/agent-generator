// Marketplace → Templates: the server's built-in starter templates (each covered by the
// project's automated acceptance tests) and the user's own templates. Search, category
// filter and a detail page with everything a template needs before it runs.

import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { marketplace, type StarterTemplate, type StarterTemplateDetail } from '@/api/marketplace';
import { personalTemplates } from '@/api/settings';
import type { Spec } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { EmptyState, ErrorState, InlineError, Loading } from '@/components/ui/feedback';
import { Select } from '@/components/ui/forms';
import { CodeBlock, KeyValue, Panel } from '@/components/ui/layout';
import { usePrefs } from '@/lib/prefs';
import { knowledgeOf, limitsOf } from '@/lib/spec-edit';
import { useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';
import { UseTemplateDialog, type TemplateSource } from './UseTemplateDialog';

function matches(t: StarterTemplate, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [t.name, t.summary, t.category, ...t.capabilities, ...t.requires.tools.map((tool) => tool.title)]
    .join(' ')
    .toLowerCase()
    .includes(q);
}

export function TemplatesTab() {
  const list = useAsync(() => marketplace.templates(), []);
  const mine = useAsync(() => personalTemplates.list(), []);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [chosen, setChosen] = useState<TemplateSource | null>(null);
  const categories = useMemo(() => [...new Set((list.data ?? []).map((t) => t.category))].sort(), [list.data]);
  const shown = (list.data ?? []).filter((t) => (!category || t.category === category) && matches(t, query));

  if (list.loading) return <Loading />;
  if (list.error || !list.data) return <ErrorState error={list.error} onRetry={list.reload} />;

  return (
    <div className="ag-stack" style={{ gap: 20 }}>
      <div className="ag-mk-toolbar">
        <div style={{ flex: '1 1 240px', maxWidth: 360 }}>
          <Input aria-label="Search templates" placeholder="Search templates" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <Select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)} style={{ width: 'auto', minWidth: 160 }}>
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </Select>
        <span className="ag-small" aria-live="polite">
          {shown.length} of {list.data.length} built-in
        </span>
      </div>

      {list.data.length === 0 ? (
        <EmptyState title="No templates on this server" />
      ) : shown.length === 0 ? (
        <EmptyState icon="search" title="No template matches">Try another word or category.</EmptyState>
      ) : (
        <div className="ag-cards">
          {shown.map((t) => (
            <div key={t.id} className="ag-card">
              <div className="ag-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <Link to={`/marketplace/templates/${encodeURIComponent(t.id)}`} className="ag-h4 ag-link" style={{ fontSize: 15 }}>
                  {t.name}
                </Link>
                <Pill>{t.category}</Pill>
              </div>
              <div className="ag-body" style={{ fontSize: 13 }}>{t.summary}</div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: tokens.ink3, lineHeight: 1.6 }}>
                {t.capabilities.slice(0, 3).map((c) => <li key={c}>{c}</li>)}
              </ul>
              <RequirementPills template={t} />
              <div style={{ flex: 1 }} />
              <div className="ag-small"><b>Try:</b> “{t.example_inputs[0]}”</div>
              <div className="ag-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                <Button size="sm" variant="primary" onClick={() => setChosen({ kind: 'starter', template: t })}>
                  Use this template <Icon name="arrow" size={12} />
                </Button>
                <Link to={`/marketplace/templates/${encodeURIComponent(t.id)}`} className="ag-btn ag-btn-ghost ag-btn-sm">
                  Details
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}

      {mine.data && mine.data.length > 0 && (
        <Panel title="Your templates" actions={<Link to="/settings/templates" className="ag-link ag-small">Manage</Link>} padded={false}>
          {mine.data.map((t) => (
            <div key={t.id} className="ag-list-row ag-row" style={{ padding: '12px 16px', flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 200 }}>
                <div style={{ fontSize: 14, fontWeight: 500 }}>{t.name}</div>
                {t.description && <div className="ag-small">{t.description}</div>}
              </div>
              <Pill variant={t.runnable ? 'ok' : 'default'}>{t.framework} · {t.runnable ? 'runs here' : 'export only'}</Pill>
              <Button size="sm" variant="ghost" onClick={() => setChosen({ kind: 'personal', template: t })}>
                Create agent from it
              </Button>
            </div>
          ))}
        </Panel>
      )}
      <InlineError error={mine.error} />

      {chosen && <UseTemplateDialog source={chosen} onClose={() => setChosen(null)} />}
    </div>
  );
}

function RequirementPills({ template: t }: { template: StarterTemplate }) {
  return (
    <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
      {t.requires.knowledge && <Pill>your documents</Pill>}
      {t.requires.network && <Pill>internet</Pill>}
      {t.requires.external_write && <Pill variant="warn">asks before acting</Pill>}
      {t.requires.credentials.map((c) => <Pill key={c}>needs {c}</Pill>)}
    </div>
  );
}

export function TemplateDetail() {
  const { templateId = '' } = useParams();
  const detail = useAsync(() => marketplace.template(templateId), [templateId]);
  const [using, setUsing] = useState(false);
  const { developer } = usePrefs();

  if (detail.loading) return <Loading />;
  if (detail.error || !detail.data) {
    return (
      <div className="ag-stack">
        <BackLink />
        <ErrorState error={detail.error} onRetry={detail.reload} title="Couldn't load this template" />
      </div>
    );
  }
  const t = detail.data;
  return (
    <div className="ag-stack" style={{ gap: 20 }}>
      <BackLink />
      <div className="ag-row" style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 16 }}>
        <div style={{ flex: 1, minWidth: 240 }}>
          <div className="ag-row" style={{ gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
            <Pill>{t.category}</Pill>
            <Pill variant="ok">built-in</Pill>
          </div>
          <h2 className="ag-h3" style={{ margin: 0 }}>{t.name}</h2>
          <p className="ag-body" style={{ margin: '6px 0 0', color: tokens.ink3, maxWidth: 640 }}>{t.summary}</p>
        </div>
        <Button variant="primary" onClick={() => setUsing(true)}>
          Use this template <Icon name="arrow" size={12} />
        </Button>
      </div>

      <div className="ag-split">
        <div className="ag-stack" style={{ gap: 16, minWidth: 0 }}>
          <Panel title="What it does">
            <ul className="ag-mk-list">{t.capabilities.map((c) => <li key={c}>{c}</li>)}</ul>
          </Panel>
          <Panel title="Try asking">
            <ul className="ag-mk-list">{t.example_inputs.map((c) => <li key={c}>“{c}”</li>)}</ul>
            <div className="ag-small" style={{ marginTop: 8 }}>Expected result: {t.expected_output}</div>
          </Panel>
          <Panel title="Acceptance checks">
            <div className="ag-small" style={{ marginBottom: 8 }}>
              What the project's automated tests check for this template, using a scripted test model. Answer quality depends on the model you choose.
            </div>
            <ul className="ag-mk-list">{t.acceptance.map((c) => <li key={c}>{c}</li>)}</ul>
          </Panel>
          <SpecPanel spec={t.spec} developer={developer} />
        </div>
        <div className="ag-stack" style={{ gap: 16, minWidth: 0 }}>
          <Panel title="Before it runs">
            {t.setup.length ? (
              <ul className="ag-mk-list">{t.setup.map((s) => <li key={s}>{s}</li>)}</ul>
            ) : (
              <div className="ag-small">Nothing to set up beyond choosing a model.</div>
            )}
          </Panel>
          <Panel title="Tools and permissions" padded={false}>
            {t.requires.tools.length === 0 ? (
              <div className="ag-small" style={{ padding: 16 }}>No tools: the agent only answers with its model.</div>
            ) : (
              t.requires.tools.map((tool) => (
                <div key={tool.id} className="ag-list-row" style={{ padding: '10px 16px' }}>
                  <Link to={`/marketplace/tools/${encodeURIComponent(toolTemplate(t, tool.id))}`} className="ag-link" style={{ fontSize: 13, fontWeight: 500 }}>
                    {tool.title}
                  </Link>
                  <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                    <Pill variant={tool.network ? 'accent' : 'default'}>{tool.network ? 'internet' : 'no internet'}</Pill>
                    <Pill variant={tool.writes ? 'warn' : 'default'}>{tool.writes ? 'changes outside systems' : 'read only'}</Pill>
                    {tool.requires_approval && <Pill variant="warn">asks before running</Pill>}
                  </div>
                </div>
              ))
            )}
          </Panel>
          <Panel title="Credentials">
            {t.requires.credentials.length ? (
              <>
                <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                  {t.requires.credentials.map((c) => <Pill key={c} mono>{c}</Pill>)}
                </div>
                <div className="ag-small" style={{ marginTop: 8 }}>Add them as secrets in the agent's Settings after creating it. They are stored encrypted and never shown again.</div>
              </>
            ) : (
              <div className="ag-small">None needed.</div>
            )}
          </Panel>
        </div>
      </div>
      {using && <UseTemplateDialog source={{ kind: 'starter', template: t }} onClose={() => setUsing(false)} />}
    </div>
  );
}

function toolTemplate(t: StarterTemplateDetail, toolId: string): string {
  return t.spec.tools?.find((tool) => tool.id === toolId)?.template ?? toolId;
}

function SpecPanel({ spec, developer }: { spec: Spec; developer: boolean }) {
  const limits = limitsOf(spec);
  const knowledge = knowledgeOf(spec);
  return (
    <Panel title="Specification">
      <KeyValue
        rows={[
          ['Framework', spec.framework],
          ['Agents', spec.agents.map((a) => a.role).join(', ')],
          ['Tasks', spec.tasks.map((task) => task.description).join(' → ')],
          ['Documents', knowledge.enabled ? `searched, ${knowledge.top_k} passages per search` : 'not used'],
          ['Limits', `${limits.max_steps} model turns per task · ${limits.max_tool_calls} tool calls · ${limits.timeout_seconds} s`],
        ]}
      />
      {developer && (
        <div style={{ marginTop: 12 }}>
          <CodeBlock maxHeight={320}>{JSON.stringify(spec, null, 2)}</CodeBlock>
        </div>
      )}
    </Panel>
  );
}

function BackLink() {
  return (
    <Link to="/marketplace/templates" className="ag-link ag-small" style={{ alignSelf: 'flex-start' }}>
      <Icon name="arrow-l" size={12} /> All templates
    </Link>
  );
}
