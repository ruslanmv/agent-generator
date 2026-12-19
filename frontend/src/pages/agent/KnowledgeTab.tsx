// Documents the agent answers from: upload, see indexing results, test retrieval, delete.

import { useRef, useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { knowledge } from '@/api/endpoints';
import type { KnowledgeFile, Passage } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { ConfirmDialog } from '@/components/ui/Dialog';
import { EmptyState, ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { Page, Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { bytes, timeAgo } from '@/lib/format';
import { useAction, useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';
import type { AgentTabProps } from './AgentWorkspace';

export function KnowledgeTab({ agent, reload: reloadAgent }: AgentTabProps) {
  const state = useAsync(() => knowledge.list(agent.id), [agent.id]);
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<string[]>([]);
  const [uploadErrors, setUploadErrors] = useState<{ name: string; error: unknown }[]>([]);
  const [dragging, setDragging] = useState(false);
  const [toDelete, setToDelete] = useState<KnowledgeFile | null>(null);

  if (state.loading) return <Page><Loading /></Page>;
  if (state.error || !state.data) return <Page><ErrorState error={state.error} onRetry={state.reload} /></Page>;
  const info = state.data;

  if (!info.enabled) {
    return (
      <Page width={820}>
        <Notice title="Documents are turned off for this agent">
          Turn on “Answer from my documents” in the{' '}
          <Link to={`/projects/${agent.id}/tools`} style={{ color: tokens.accent }}>Tools</Link> tab. That creates a new version of the agent with document search.
        </Notice>
      </Page>
    );
  }

  const accept = info.accepted_types.map((t) => `.${t}`).join(',');

  const upload = async (files: FileList | File[]) => {
    const list = Array.from(files);
    setUploadErrors([]);
    for (const file of list) {
      setUploading((u) => [...u, file.name]);
      try {
        const saved = await knowledge.upload(agent.id, file);
        state.setData((current) => (current ? { ...current, files: [saved, ...current.files], total_bytes: current.total_bytes + saved.size_bytes } : current));
        if (saved.status === 'ready') toast(`${saved.filename} is ready`);
      } catch (error) {
        setUploadErrors((e) => [...e, { name: file.name, error }]);
      } finally {
        setUploading((u) => u.filter((n) => n !== file.name));
      }
    }
    state.reload();
    reloadAgent();
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length) void upload(e.dataTransfer.files);
  };

  return (
    <Page width={980}>
      <div className="ag-split">
        <div className="ag-stack" style={{ gap: 20 }}>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            style={{
              border: `1px dashed ${dragging ? tokens.accent : tokens.borderStrong}`,
              background: dragging ? tokens.accentHi : tokens.surface,
              padding: '28px 20px',
              textAlign: 'center',
            }}
          >
            <Icon name="upload" size={20} stroke={tokens.ink3} />
            <div className="ag-h4" style={{ margin: '8px 0 4px' }}>Drop files here</div>
            <div className="ag-small" style={{ marginBottom: 12 }}>
              {info.accepted_types.map((t) => t.toUpperCase()).join(', ')} · up to {bytes(info.max_file_bytes)} each
            </div>
            <input
              ref={input}
              type="file"
              multiple
              accept={accept}
              className="ag-sr-only"
              aria-label="Choose files to upload"
              onChange={(e) => {
                if (e.target.files?.length) void upload(e.target.files);
                e.target.value = '';
              }}
            />
            <Button size="sm" onClick={() => input.current?.click()} disabled={uploading.length > 0}>
              {uploading.length ? `Uploading ${uploading.length}…` : 'Choose files'}
            </Button>
          </div>
          {uploadErrors.map(({ name, error }) => (
            <div key={name}>
              <div className="ag-small" style={{ marginBottom: 2 }}>{name}</div>
              <InlineError error={error} />
            </div>
          ))}

          <Panel title={`Documents · ${info.files.length}`} padded={false}>
            {info.files.length === 0 ? (
              <div style={{ padding: 16 }}>
                <EmptyState
                  icon="doc"
                  title="Give your agent documents to work with."
                  action={
                    <Button size="sm" variant="primary" onClick={() => input.current?.click()}>
                      <Icon name="upload" size={13} /> Upload documents
                    </Button>
                  }
                >
                  Upload the files this agent should answer from: TXT, Markdown, PDF or CSV. They are only used by this agent, and its answers name the document they come from.
                </EmptyState>
              </div>
            ) : (
              info.files.map((file) => (
                <div key={file.id} className="ag-list-row" style={{ display: 'flex', gap: 12, padding: '12px 16px', alignItems: 'center' }}>
                  <Icon name="doc" size={16} stroke={tokens.ink3} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{file.filename}</div>
                    <div className="ag-small">
                      {bytes(file.size_bytes)} · {file.status === 'ready' ? `${file.passages} passages` : file.error ?? file.status} · {timeAgo(file.created_at)}
                    </div>
                  </div>
                  <Pill variant={file.status === 'ready' ? 'ok' : file.status === 'failed' ? 'err' : 'default'}>{file.status}</Pill>
                  <Button size="sm" variant="ghost" iconOnly aria-label={`Delete ${file.filename}`} onClick={() => setToDelete(file)}>
                    <Icon name="trash" size={13} />
                  </Button>
                </div>
              ))
            )}
          </Panel>
        </div>

        <div className="ag-stack" style={{ gap: 20 }}>
          <SearchPanel agentId={agent.id} disabled={!info.files.some((f) => f.status === 'ready')} />
          <Panel title="Limits">
            <div className="ag-small" style={{ lineHeight: 1.8 }}>
              {bytes(info.total_bytes)} of {bytes(info.max_bytes)} used<br />
              {info.files.length} of {info.max_files} files<br />
              Documents are private to this agent and are not included in exports unless you choose to.
            </div>
          </Panel>
        </div>
      </div>

      {toDelete && (
        <ConfirmDialog
          title="Delete document?"
          confirmLabel="Delete"
          danger
          onClose={() => setToDelete(null)}
          onConfirm={async () => {
            await knowledge.remove(agent.id, toDelete.id);
            state.setData((current) =>
              current ? { ...current, files: current.files.filter((f) => f.id !== toDelete.id), total_bytes: current.total_bytes - toDelete.size_bytes } : current,
            );
            toast('Document deleted');
            reloadAgent();
          }}
        >
          <b>{toDelete.filename}</b> and its passages will be removed. The agent will no longer answer from it.
        </ConfirmDialog>
      )}
    </Page>
  );
}

function SearchPanel({ agentId, disabled }: { agentId: string; disabled: boolean }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Passage[] | null>(null);
  const search = useAction(async () => setResults(await knowledge.search(agentId, query.trim())));
  return (
    <Panel title="Test what the agent finds">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim()) void search.run();
        }}
        className="ag-row"
      >
        <Input aria-label="Search the documents" placeholder="Ask about your documents…" value={query} onChange={(e) => setQuery(e.target.value)} disabled={disabled} />
        <Button type="submit" size="sm" disabled={disabled || !query.trim() || search.busy} style={{ height: 36 }}>
          Search
        </Button>
      </form>
      {disabled && <div className="ag-small" style={{ marginTop: 8 }}>Upload a document first.</div>}
      <InlineError error={search.error} />
      {results && (
        <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {results.length === 0 && <div className="ag-small">No passage matches. The agent would say it found nothing.</div>}
          {results.map((p, i) => (
            <div key={i} style={{ borderLeft: `2px solid ${tokens.border}`, paddingLeft: 10 }}>
              <div className="ag-small">
                <b>{p.document}</b> · {p.locator} · score {p.score.toFixed(2)}
              </div>
              <div style={{ fontSize: 13, color: tokens.ink2, marginTop: 2 }}>{p.text.length > 300 ? `${p.text.slice(0, 300)}…` : p.text}</div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
