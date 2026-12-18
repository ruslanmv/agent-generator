// Review a draft an assistant planned over MCP, and approve its exact specification.
//
// Nothing is created from a draft until a signed-in person approves the hash shown here.
// Approving returns a single-use, expiring reference to give back to the assistant; the
// server stores only a hash of it, so it is shown once.

import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { draftsApi, type Draft, type DraftApproval, type DraftTool } from '@/api/mcp';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Pill } from '@/components/primitives/Pill';
import { ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { CodeBlock, CopyButton, KeyValue, Page, PageHeader, Panel } from '@/components/ui/layout';
import { dateTime, humanize } from '@/lib/format';
import { useDocumentTitle } from '@/lib/use-document-title';
import { useAction, useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';

const STATE_LABEL: Record<Draft['state'], string> = {
  awaiting_review: 'Awaiting review',
  approved: 'Approved',
  consumed: 'Agent created',
};

export function DraftReviewPage() {
  const { draftId = '' } = useParams();
  const draft = useAsync(() => draftsApi.get(draftId), [draftId]);
  const [approval, setApproval] = useState<DraftApproval | null>(null);
  useDocumentTitle('Review draft');

  const approve = useAction(async (specHash: string) => {
    const result = await draftsApi.approve(draftId, specHash);
    setApproval(result);
    draft.reload();
  });

  if (draft.loading) return <Page><Loading label="Loading the draft…" /></Page>;
  if (draft.error || !draft.data) {
    return (
      <Page width={860}>
        <ErrorState title="Couldn't load this draft" error={draft.error} onRetry={draft.reload} />
      </Page>
    );
  }
  const d = draft.data;
  const blocked = d.expired || d.state === 'consumed' || d.errors.length > 0;

  return (
    <Page width={1080}>
      <PageHeader
        eyebrow="Review a planned agent"
        title={
          <span className="ag-row" style={{ gap: 10, flexWrap: 'wrap' }}>
            {d.name || 'Untitled agent'}
            <Pill variant={d.expired ? 'err' : d.state === 'awaiting_review' ? 'warn' : 'ok'}>
              {d.expired ? 'Expired' : STATE_LABEL[d.state]}
            </Pill>
          </span>
        }
        subtitle="An assistant connected over MCP planned this agent. Nothing is created until you approve this exact specification."
      />

      <div className="ag-split">
        <div className="ag-stack" style={{ gap: 20, minWidth: 0 }}>
          {d.state === 'consumed' && d.agent_id && (
            <Notice tone="ok" title="An agent was created from this draft">
              <Link to={`/projects/${d.agent_id}`}>Open the project</Link>
            </Notice>
          )}
          {d.expired && d.state !== 'consumed' && (
            <Notice tone="err" title="This draft has expired">
              Drafts expire {dateTime(d.expires_at)}. Ask the assistant to plan the agent again.
            </Notice>
          )}
          {d.errors.length > 0 && (
            <Notice tone="err" title="This draft can't be created">
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                {d.errors.map((line) => <li key={line}>{line}</li>)}
              </ul>
            </Notice>
          )}
          {d.warnings.length > 0 && (
            <Notice tone="warn" title="Warnings">
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                {d.warnings.map((line) => <li key={line}>{line}</li>)}
              </ul>
            </Notice>
          )}

          <Panel title="Summary">
            {d.description && <p className="ag-body" style={{ marginTop: 0 }}>{d.description}</p>}
            <KeyValue
              rows={[
                ['Framework', d.framework || '—'],
                ['Planned by', d.planner_detail || humanize(d.planner)],
                ['Model', d.model ?? 'Server default'],
                ['Connection', d.connection ? `${d.connection.name} (${d.connection.kind})` : 'None'],
                ['Template', d.template_id ?? '—'],
                ['Can run here', d.runnable ? 'Yes' : 'No — export only'],
                ['Planned', dateTime(d.created_at)],
                ['Expires', dateTime(d.expires_at)],
              ]}
            />
          </Panel>

          <Panel title="Tools and permissions">
            <KeyValue
              rows={[
                ['Network access', d.permissions.network ? 'Yes' : 'No'],
                ['Writes to other systems', d.permissions.external_write ? 'Yes' : 'No'],
                ['Uses knowledge', d.permissions.knowledge ? 'Yes' : 'No'],
                ['Asks you before', d.permissions.require_approval.length ? d.permissions.require_approval.join(', ') : 'Nothing'],
              ]}
            />
            <div className="ag-stack" style={{ gap: 0, marginTop: 14 }}>
              {d.tools.length === 0 && <div className="ag-small">This agent uses no tools.</div>}
              {d.tools.map((tool) => <ToolRow key={tool.id} tool={tool} />)}
            </div>
          </Panel>

          <Panel title={`Agents (${d.agents.length})`}>
            <div className="ag-stack" style={{ gap: 12 }}>
              {d.agents.map((agent) => (
                <div key={agent.id}>
                  <div className="ag-h4">{agent.role || agent.id}</div>
                  <div className="ag-body" style={{ color: tokens.ink3 }}>{agent.goal}</div>
                  {agent.tools.length > 0 && <div className="ag-small ag-mono">tools: {agent.tools.join(', ')}</div>}
                </div>
              ))}
            </div>
          </Panel>

          <Panel title={`Tasks (${d.tasks.length})`}>
            <ol style={{ margin: 0, paddingLeft: 20 }} className="ag-stack">
              {d.tasks.map((task) => (
                <li key={task.id} style={{ overflowWrap: 'anywhere' }}>
                  <div className="ag-body">{task.description}</div>
                  <div className="ag-small">
                    by {task.agent_id}
                    {task.expected_output && ` · returns: ${task.expected_output}`}
                    {task.depends_on.length > 0 && ` · after: ${task.depends_on.join(', ')}`}
                  </div>
                </li>
              ))}
            </ol>
            <div className="ag-small" style={{ marginTop: 12 }}>
              Limits: {d.limits.max_steps ?? '—'} steps · {d.limits.max_tool_calls ?? '—'} tool calls ·{' '}
              {d.limits.timeout_seconds ? `${d.limits.timeout_seconds}s` : '—'} timeout
            </div>
          </Panel>

          <Panel title="Full specification">
            {d.redacted_fields.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <Notice tone="info" title="Credential-looking values are hidden">
                  <span className="ag-mono">{d.redacted_fields.join(', ')}</span>
                </Notice>
              </div>
            )}
            <CodeBlock maxHeight={420}>{JSON.stringify(d.spec, null, 2)}</CodeBlock>
          </Panel>
        </div>

        <div className="ag-stack" style={{ gap: 20, minWidth: 0 }}>
          <Panel title="Approve">
            <div className="ag-stack" style={{ gap: 12 }}>
              <div>
                <div className="ag-small">Specification hash</div>
                <div className="ag-mono" style={{ fontSize: 12, overflowWrap: 'anywhere', color: tokens.ink2 }}>{d.spec_hash}</div>
                <CopyButton text={d.spec_hash} label="Copy hash" />
              </div>
              {approval ? (
                <ApprovalReference approval={approval} />
              ) : (
                d.state === 'approved' && !d.expired && (
                  <Notice tone="info">
                    Approved {dateTime(d.approved_at)}. The reference is shown only once; approve again to get a new one.
                  </Notice>
                )
              )}
              <Button
                variant="primary"
                disabled={blocked || approve.busy}
                onClick={() => void approve.run(d.spec_hash)}
              >
                <Icon name="shield" size={13} />
                {approve.busy ? 'Approving…' : approval || d.state === 'approved' ? 'Approve again' : 'Approve this specification'}
              </Button>
              <InlineError error={approve.error} />
              <div className="ag-small">
                Approving lets the assistant create one agent from exactly this hash. It does not run the
                agent, share credentials or change anything else.
              </div>
            </div>
          </Panel>
        </div>
      </div>
    </Page>
  );
}

function ToolRow({ tool }: { tool: DraftTool }) {
  return (
    <div className="ag-list-row" style={{ padding: '10px 0', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
        <span className="ag-h4">{tool.title || tool.template}</span>
        <span className="ag-small ag-mono">{tool.id}</span>
      </div>
      <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
        {!tool.known && <Pill variant="err">Not in this server's catalogue</Pill>}
        {tool.network && <Pill variant="warn">Network</Pill>}
        {tool.writes && <Pill variant="warn">Writes externally</Pill>}
        {tool.requires_approval && <Pill variant="accent">Asks before running</Pill>}
        {tool.known && !tool.network && !tool.writes && <Pill>No network or external writes</Pill>}
      </div>
      {tool.credentials.length > 0 && (
        <div className="ag-small">Needs credentials: <span className="ag-mono">{tool.credentials.join(', ')}</span></div>
      )}
    </div>
  );
}

function ApprovalReference({ approval }: { approval: DraftApproval }) {
  return (
    <Notice tone="ok" title="Approved — give this reference to the assistant">
      <div className="ag-mono" style={{ fontSize: 12, overflowWrap: 'anywhere', margin: '6px 0' }}>{approval.approval_ref}</div>
      <CopyButton text={approval.approval_ref} label="Copy reference" />
      <div style={{ marginTop: 6 }}>
        Works once, for this draft and hash, until {dateTime(approval.expires_at)}. It is not shown again.
      </div>
    </Notice>
  );
}
