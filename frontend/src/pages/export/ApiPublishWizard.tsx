// Export center › API endpoint: publish a pinned version with its own key, after a
// checklist and explicit consent; show the key once; revoke.

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import { ship as shipApi } from '@/api/ship';
import type { Agent, Publish } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Checkbox } from '@/components/primitives/Input';
import { ConfirmDialog, Dialog } from '@/components/ui/Dialog';
import { ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { CodeBlock, CopyButton, KeyValue, Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { dateTime } from '@/lib/format';
import { projectPath } from '@/lib/navigation';
import { useCapabilities } from '@/lib/session';
import { curlExample, requiredSecretNames } from '@/lib/ship';
import { useAction, useAsync } from '@/lib/useAsync';
import { Checklist, type CheckItem } from './parts';
import type { ShipVersion } from './useShip';

export function ApiPublishWizard({ agent, ship, reload }: { agent: Agent; ship: ShipVersion; reload: () => void }) {
  const capabilities = useCapabilities();
  const toast = useToast();
  const target = capabilities.publish_targets.find((t) => t.id === 'api');
  const status = useAsync(() => agents.publishStatus(agent.id), [agent.id]);
  const [consent, setConsent] = useState(false);
  const [issued, setIssued] = useState<Publish | null>(null);
  const [confirm, setConfirm] = useState<'republish' | 'revoke' | null>(null);
  const v = ship.detail.data;
  const number = ship.number;
  useEffect(() => setConsent(false), [number]);

  const publish = useAction(async () => {
    if (!number) return;
    const result = await shipApi.publish(agent.id, number);
    setIssued(result);
    status.setData(result);
    setConsent(false);
    reload();
  });

  if (!number) return <Notice>This agent has no saved version to publish.</Notice>;
  if (ship.detail.error) return <ErrorState error={ship.detail.error} onRetry={ship.detail.reload} />;
  if (!v) return <Loading label="Loading version…" />;

  const spec = v.spec;
  const required = requiredSecretNames(spec, capabilities.tools);
  const missing = required.filter((name) => !agent.secrets_set.includes(name));
  const errors = v.validation.errors ?? [];
  const warnings = v.validation.warnings ?? [];
  const model = spec.llm?.model ?? '';
  const writes = (spec.tools ?? []).some((t) => capabilities.tools.find((c) => c.name === t.template)?.writes);
  const available = target?.available ?? false;

  const items: CheckItem[] = [
    {
      state: available ? 'ok' : 'fail',
      title: available ? 'This server runs published agents' : 'Publishing is not available on this server',
      detail: available ? undefined : target?.reason,
    },
    {
      state: 'info',
      title: `Calls will run version ${number}`,
      detail:
        'The endpoint is pinned to this version: its specification and generated runtime answer every call until you publish again. Editing or restoring the agent does not change what the endpoint runs.',
    },
    v.runnable
      ? { state: 'ok', title: 'Runs on this server', detail: 'LangGraph runtime in a separate worker process.' }
      : { state: 'fail', title: 'Export-only version', detail: `Version ${number} is a ${spec.framework} project. Only LangGraph agents run here; export it instead.` },
    v.runnable && errors.length === 0
      ? { state: warnings.length ? 'warn' : 'ok', title: warnings.length ? `Checks passed with ${warnings.length} warnings` : 'Generation checks passed', detail: warnings.join(' ') || undefined }
      : v.runnable
        ? { state: 'fail', title: 'Checks failed', detail: errors.join(' ') }
        : { state: 'info', title: 'Checks', detail: 'Not applicable to an export-only version.' },
    model
      ? { state: 'ok', title: `Model ${model}`, detail: 'Part of the version.' }
      : { state: 'fail', title: 'No model chosen', detail: 'Choose a model in the project settings; that creates a new version to publish.' },
    agent.connection
      ? {
          state: 'ok',
          title: `Model connection: ${agent.connection.name}`,
          detail: "The connection is a project setting, not part of the version: calls use the project's connection at the time they run.",
        }
      : { state: 'fail', title: 'No model connection', detail: 'Choose one in the project settings.' },
    required.length === 0
      ? { state: 'ok', title: 'No tool secrets needed' }
      : missing.length
        ? { state: 'warn', title: `Missing secrets: ${missing.join(', ')}`, detail: 'Tools that need them fail until you add them in the Tools tab.' }
        : { state: 'ok', title: `Tool secrets set: ${required.join(', ')}`, detail: 'Stored encrypted on this server; never shown or exported.' },
    ...(spec.knowledge?.enabled && agent.knowledge_files === 0
      ? [{ state: 'warn' as const, title: 'Knowledge is on, but no document is uploaded', detail: 'Answers will not have sources until you upload one.' }]
      : []),
    {
      state: 'info',
      title: 'Access: anyone holding the key',
      detail:
        'There are no private, workspace, organisation or public visibility levels on this server: the key is the only access control. Calls are rate limited per agent and appear in your Activity.',
    },
  ];
  const blocked = !available || !v.runnable || errors.length > 0 || !model || !agent.connection;
  const published = status.data?.published ?? false;

  return (
    <div className="ag-ship-grid">
      <Panel title={`Publish version ${number} as an API endpoint`}>
        <div className="ag-stack" style={{ gap: 16 }}>
          <Checklist items={items} />
          <label className="ag-row" style={{ alignItems: 'flex-start', fontSize: 13, lineHeight: 1.5, cursor: blocked ? 'default' : 'pointer' }}>
            <Checkbox checked={consent} onChange={setConsent} disabled={blocked} />
            <span>
              I understand that each call runs version {number} with my model connection, can incur provider costs, counts toward my run limits and may use
              the tools this version is permitted to use{writes ? ', including tools that change things outside the agent' : ''}. Actions that need approval wait
              for me in Activity.
            </span>
          </label>
          <InlineError error={publish.error} />
          <div className="ag-row" style={{ flexWrap: 'wrap' }}>
            <Button
              variant="primary"
              size="sm"
              disabled={blocked || !consent || publish.busy}
              onClick={() => (published ? setConfirm('republish') : void publish.run())}
            >
              <Icon name="rocket" size={13} /> {publish.busy ? 'Publishing…' : published ? `Publish version ${number} again` : `Publish version ${number}`}
            </Button>
            {published && <span className="ag-small">Publishing again issues a new key; the current key stops working.</span>}
          </div>
        </div>
      </Panel>

      <Panel title="Endpoint">
        {status.loading && <Loading padded={false} />}
        {status.error && <ErrorState error={status.error} onRetry={status.reload} />}
        {status.data && !published && <div className="ag-small">Not published. Nothing is reachable with a key until you publish.</div>}
        {status.data && published && (
          <div className="ag-stack" style={{ gap: 14 }}>
            <KeyValue
              rows={[
                [
                  'Endpoint',
                  <span key="e" className="ag-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <span className="ag-mono" style={{ overflowWrap: 'anywhere' }}>{status.data.endpoint}</span>
                    {status.data.endpoint && <CopyButton text={status.data.endpoint} />}
                  </span>,
                ],
                ['Key', <span className="ag-mono" key="k">agk_…{status.data.key_hint}</span>],
                [
                  'Serves',
                  status.data.pinned ? `Version ${status.data.version} (pinned)` : `The current version (v${status.data.version ?? '–'}), not pinned`,
                ],
                ['Published', dateTime(status.data.published_at)],
              ]}
            />
            {!status.data.pinned && (
              <Notice tone="warn">
                This endpoint was published before versions were pinned, so calls follow whatever version is current. Publish again to pin one.
              </Notice>
            )}
            {status.data.pinned && status.data.version !== agent.version && (
              <Notice>
                Calls run version {status.data.version}; the project's current version is {agent.version}. Publish version {agent.version} to serve it.
              </Notice>
            )}
            {status.data.endpoint && (
              <div className="ag-stack" style={{ gap: 6 }}>
                <span className="ag-cap">Call it</span>
                <CodeBlock>{curlExample(status.data.endpoint, '$AGENT_KEY')}</CodeBlock>
                <span className="ag-small">The key itself is shown only once, when it is issued. Keep it in AGENT_KEY.</span>
              </div>
            )}
            <div className="ag-row" style={{ flexWrap: 'wrap' }}>
              <Button size="sm" variant="danger" onClick={() => setConfirm('revoke')}>
                Revoke and stop publishing
              </Button>
              <Link to={projectPath(agent.id, 'activity')} className="ag-btn ag-btn-ghost ag-btn-sm">
                <Icon name="activity" size={13} /> Calls in Activity
              </Link>
            </div>
          </div>
        )}
      </Panel>

      {issued?.api_key && (
        <Dialog
          title="Your API key"
          onClose={() => setIssued(null)}
          width={720}
          footer={
            <Button size="sm" variant="primary" onClick={() => setIssued(null)}>
              I saved it
            </Button>
          }
        >
          <div className="ag-stack">
            <Notice tone="warn">Copy the key now. It is stored only as a hash and cannot be shown again.</Notice>
            <div className="ag-row" style={{ flexWrap: 'wrap' }}>
              <code className="ag-mono" style={{ fontSize: 13, overflowWrap: 'anywhere' }}>{issued.api_key}</code>
              <CopyButton text={issued.api_key} />
            </div>
            <KeyValue
              rows={[
                ['Endpoint', <span className="ag-mono" key="e">{issued.endpoint}</span>],
                ['Serves', `Version ${issued.version} (pinned)`],
              ]}
            />
            <div className="ag-cap">Example</div>
            <CodeBlock>{curlExample(issued.endpoint ?? '', issued.api_key)}</CodeBlock>
          </div>
        </Dialog>
      )}
      {confirm && (
        <ConfirmDialog
          title={confirm === 'republish' ? `Publish version ${number} with a new key?` : 'Revoke the key and stop publishing?'}
          confirmLabel={confirm === 'republish' ? 'Publish with a new key' : 'Revoke'}
          danger={confirm === 'revoke'}
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            if (confirm === 'republish') {
              await publish.run();
            } else {
              status.setData(await agents.unpublish(agent.id));
              toast('No longer published');
              reload();
            }
          }}
        >
          {confirm === 'republish'
            ? `The current key stops working immediately and the endpoint is pinned to version ${number}. Programs using the old key need the new one.`
            : 'The endpoint stops accepting calls and the key stops working. Runs already started finish.'}
        </ConfirmDialog>
      )}
    </div>
  );
}
