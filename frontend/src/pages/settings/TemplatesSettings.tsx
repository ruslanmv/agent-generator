// Templates: your own templates (saved from your agents' versions) and the server's
// built-in starter templates (read-only). A template is a copy of a specification:
// deleting or renaming it never changes an agent, and documents and secrets are not part
// of it.

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import { marketplace } from '@/api/marketplace';
import { personalTemplates, type PersonalTemplate } from '@/api/settings';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { ConfirmDialog, Dialog } from '@/components/ui/Dialog';
import { EmptyState, ErrorState, InlineError, Loading } from '@/components/ui/feedback';
import { Field, Select, Textarea } from '@/components/ui/forms';
import { Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { timeAgo } from '@/lib/format';
import { useProjects } from '@/lib/project-context';
import { useAction, useAsync } from '@/lib/useAsync';
import { UseTemplateDialog } from '@/pages/marketplace/UseTemplateDialog';

export function TemplatesSettings() {
  const mine = useAsync(() => personalTemplates.list(), []);
  const builtIn = useAsync(() => marketplace.templates(), []);
  const { projects } = useProjects();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const [using, setUsing] = useState<PersonalTemplate | null>(null);
  const [renaming, setRenaming] = useState<PersonalTemplate | null>(null);
  const [deleting, setDeleting] = useState<PersonalTemplate | null>(null);
  const agentName = (id: string | null) => (id ? projects?.find((p) => p.id === id)?.name : undefined);

  return (
    <div className="ag-stack" style={{ gap: 20, maxWidth: 860 }}>
      <Panel
        title="Your templates"
        actions={
          <Button size="sm" variant="primary" onClick={() => setSaving(true)} disabled={!projects?.length}>
            <Icon name="plus" size={12} /> Save an agent as a template
          </Button>
        }
        padded={false}
      >
        <div className="ag-small" style={{ padding: '12px 16px 0' }}>
          A template keeps a copy of one version's specification, so you can start new agents from it. Only you can see your templates.
        </div>
        {mine.loading && <Loading />}
        {mine.error && <div style={{ padding: 16 }}><ErrorState error={mine.error} onRetry={mine.reload} /></div>}
        {mine.data?.length === 0 && (
          <div style={{ padding: 16 }}>
            <EmptyState icon="layers" title="No templates yet">
              {projects?.length ? 'Save one of your agents as a template to reuse its design.' : 'Create an agent first; you can then save it as a template.'}
            </EmptyState>
          </div>
        )}
        {mine.data && mine.data.length > 0 && (
          <div style={{ marginTop: 8 }}>
            {mine.data.map((t) => {
              const source = agentName(t.source_agent_id);
              return (
                <div key={t.id} className="ag-list-row" style={{ padding: '12px 16px' }}>
                  <div className="ag-row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
                    <div style={{ flex: 1, minWidth: 220 }}>
                      <div style={{ fontSize: 14, fontWeight: 500 }}>{t.name}</div>
                      {t.description && <div className="ag-small" style={{ marginTop: 2 }}>{t.description}</div>}
                      <div className="ag-small" style={{ marginTop: 4 }}>
                        {t.agents} agent{t.agents === 1 ? '' : 's'} · {t.tasks} task{t.tasks === 1 ? '' : 's'} · {t.tools.length} tool{t.tools.length === 1 ? '' : 's'}
                        {t.knowledge ? ' · uses documents' : ''} · saved {timeAgo(t.created_at)}
                        {t.source_agent_id && (source ? ` from ${source}` : ' from an agent that was since deleted')}
                        {t.source_version ? ` (version ${t.source_version})` : ''}
                      </div>
                    </div>
                    <Pill variant={t.runnable ? 'ok' : 'default'}>{t.framework} · {t.runnable ? 'runs here' : 'export only'}</Pill>
                  </div>
                  <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                    <Button size="sm" variant="ghost" onClick={() => setUsing(t)}>Create agent from this template</Button>
                    <Button size="sm" variant="ghost" onClick={() => setRenaming(t)}>Rename</Button>
                    <Button size="sm" variant="ghost" onClick={() => setDeleting(t)}>Delete</Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      <Panel title="Built-in starter templates" padded={false}>
        <div className="ag-small" style={{ padding: '12px 16px 0' }}>
          Provided by this server and covered by the project's automated tests. They cannot be edited; create an agent from one and change it there.
        </div>
        {builtIn.loading && <Loading />}
        {builtIn.error && <div style={{ padding: 16 }}><ErrorState error={builtIn.error} onRetry={builtIn.reload} /></div>}
        {builtIn.data?.length === 0 && <div className="ag-small" style={{ padding: 16 }}>This server offers no starter templates.</div>}
        {builtIn.data && builtIn.data.length > 0 && (
          <div style={{ marginTop: 8 }}>
            {builtIn.data.map((t) => (
              <div key={t.id} className="ag-list-row ag-row" style={{ padding: '10px 16px', flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 200 }}>
                  <div style={{ fontSize: 14, fontWeight: 500 }}>{t.name}</div>
                  <div className="ag-small">{t.summary}</div>
                </div>
                <Pill>{t.category}</Pill>
                <Link to={`/marketplace/templates/${encodeURIComponent(t.id)}`} className="ag-btn ag-btn-ghost ag-btn-sm">View</Link>
              </div>
            ))}
          </div>
        )}
      </Panel>

      {saving && (
        <SaveTemplateDialog
          onClose={() => setSaving(false)}
          onSaved={(t) => {
            setSaving(false);
            toast(`Saved “${t.name}”`);
            mine.reload();
          }}
        />
      )}
      {using && <UseTemplateDialog source={{ kind: 'personal', template: using }} onClose={() => setUsing(null)} />}
      {renaming && (
        <RenameDialog
          template={renaming}
          onClose={() => setRenaming(null)}
          onSaved={() => {
            setRenaming(null);
            toast('Template updated');
            mine.reload();
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete “${deleting.name}”?`}
          confirmLabel="Delete"
          danger
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await personalTemplates.remove(deleting.id);
            toast('Template deleted');
            mine.reload();
          }}
        >
          Agents created from it are not affected.
        </ConfirmDialog>
      )}
    </div>
  );
}

function SaveTemplateDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (t: PersonalTemplate) => void }) {
  const { projects } = useProjects();
  const withVersions = (projects ?? []).filter((p) => p.version != null);
  const [agentId, setAgentId] = useState(withVersions[0]?.id ?? '');
  const [version, setVersion] = useState<number | ''>('');
  const [name, setName] = useState(withVersions[0]?.name ?? '');
  const [description, setDescription] = useState('');
  const versions = useAsync(() => (agentId ? agents.versions(agentId) : Promise.resolve([])), [agentId]);

  const save = useAction(async () => {
    const created = await personalTemplates.create({
      name: name.trim(),
      description: description.trim(),
      agent_id: agentId,
      version: version === '' ? null : version,
    });
    onSaved(created);
  });

  return (
    <Dialog
      title="Save an agent as a template"
      onClose={onClose}
      width={560}
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={onClose} disabled={save.busy}>Cancel</Button>
          <Button size="sm" variant="primary" onClick={() => void save.run()} disabled={save.busy || !agentId || !name.trim()}>
            {save.busy ? 'Saving…' : 'Save template'}
          </Button>
        </>
      }
    >
      {withVersions.length === 0 ? (
        <EmptyState title="No agent with a specification">Create an agent first.</EmptyState>
      ) : (
        <div className="ag-stack">
          <Field label="Agent" htmlFor="st-agent">
            <Select
              id="st-agent"
              value={agentId}
              onChange={(e) => {
                setAgentId(e.target.value);
                setVersion('');
                const picked = withVersions.find((p) => p.id === e.target.value);
                if (picked) setName(picked.name);
              }}
            >
              {withVersions.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Version" htmlFor="st-version" hint="The template copies this version's specification; later versions do not change it.">
            {versions.loading ? (
              <Loading label="Loading versions…" padded={false} />
            ) : versions.error ? (
              <InlineError error={versions.error} />
            ) : (
              <Select id="st-version" value={String(version)} onChange={(e) => setVersion(e.target.value ? Number(e.target.value) : '')}>
                <option value="">Current version</option>
                {(versions.data ?? []).map((v) => (
                  <option key={v.id} value={v.number}>
                    Version {v.number}{v.note ? ` — ${v.note}` : ''}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Template name" htmlFor="st-name">
            <Input id="st-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Description (optional)" htmlFor="st-desc">
            <Textarea id="st-desc" value={description} maxLength={500} rows={3} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <div className="ag-small">Documents, secrets and the model connection are not copied.</div>
          <InlineError error={save.error} />
        </div>
      )}
    </Dialog>
  );
}

function RenameDialog({ template, onClose, onSaved }: { template: PersonalTemplate; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(template.name);
  const [description, setDescription] = useState(template.description);
  const save = useAction(async () => {
    await personalTemplates.update(template.id, { name: name.trim(), description: description.trim() });
    onSaved();
  });
  return (
    <Dialog
      title="Rename template"
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={onClose} disabled={save.busy}>Cancel</Button>
          <Button size="sm" variant="primary" onClick={() => void save.run()} disabled={save.busy || !name.trim()}>
            {save.busy ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <div className="ag-stack">
        <Field label="Template name" htmlFor="rt-name">
          <Input id="rt-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Description" htmlFor="rt-desc">
          <Textarea id="rt-desc" value={description} maxLength={500} rows={3} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div className="ag-small">The saved specification does not change.</div>
        <InlineError error={save.error} />
      </div>
    </Dialog>
  );
}
