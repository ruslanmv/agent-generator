// Data & privacy: usage, a full workspace export, what this server records about you and
// how long it keeps it — all read from the server's real settings. Recording is controlled
// by the operator; the security audit log is always on.

import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { accountData, type Privacy, type Recording } from '@/api/settings';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Checkbox } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { KeyValue, Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { fs } from '@/lib/platform';
import { useAction, useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';
import { UsageSettings } from './UsageSettings';

export function DataSettings() {
  return (
    <div className="ag-stack" style={{ gap: 20, maxWidth: 820 }}>
      <UsageSettings />
      <ExportPanel />
      <PrivacyPanels />
      <Panel title="Delete your account">
        <div className="ag-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div className="ag-small" style={{ maxWidth: 520 }}>
            Deleting your account removes your agents, versions, documents, secrets, model connections, templates, preferences, runs and
            published endpoints. Export your workspace first if you want to keep a copy.
          </div>
          <Link to="/settings/account" className="ag-btn ag-btn-ghost ag-btn-sm">Go to Account</Link>
        </div>
      </Panel>
    </div>
  );
}

function ExportPanel() {
  const toast = useToast();
  const [withDocuments, setWithDocuments] = useState(false);
  const run = useAction(async () => {
    const file = await accountData.export(withDocuments);
    const saved = await fs.saveFile(file.filename, file.bytes, 'application/json');
    if (saved !== null) toast('Workspace exported');
  });
  return (
    <Panel title="Export your workspace">
      <div className="ag-stack" style={{ gap: 12 }}>
        <div className="ag-small">
          One JSON file with your agents and every version's specification, document names and checksums, model connections, your templates
          and preferences. Secret values, API keys and pairing tokens are never included; run history is not included.
        </div>
        <label className="ag-row" style={{ gap: 10, fontSize: 13, cursor: 'pointer' }}>
          <Checkbox checked={withDocuments} onChange={setWithDocuments} label="Include the contents of uploaded documents" />
          <span aria-hidden="true">Include the contents of uploaded documents (larger file)</span>
        </label>
        <div className="ag-row" style={{ flexWrap: 'wrap' }}>
          <Button variant="primary" onClick={() => void run.run()} disabled={run.busy}>
            <Icon name="download" size={13} /> {run.busy ? 'Preparing…' : 'Download workspace (JSON)'}
          </Button>
        </div>
        <InlineError error={run.error} />
      </div>
    </Panel>
  );
}

function PrivacyPanels() {
  const facts = useAsync(() => accountData.privacy(), []);
  if (facts.loading) return <Panel title="What this server records"><Loading padded={false} /></Panel>;
  if (facts.error || !facts.data) {
    return (
      <Panel title="What this server records">
        <ErrorState error={facts.error} onRetry={facts.reload} />
      </Panel>
    );
  }
  return <PrivacyFacts facts={facts.data} />;
}

const EVENT_LABEL: Record<string, string> = {
  account_created: 'account created',
  agent_planned: 'agent drafted',
  agent_created: 'agent created',
  agent_version_created: 'version saved',
  agent_deleted: 'agent deleted',
  agent_exported: 'agent exported',
  agent_published: 'agent published',
  knowledge_uploaded: 'document uploaded',
  connection_created: 'connection added',
  run_queued: 'run started',
  run_finished: 'run finished',
  workspace_exported: 'workspace exported',
};

function PrivacyFacts({ facts }: { facts: Privacy }) {
  const events = Object.entries(facts.product_analytics.your_events).sort((a, b) => b[1] - a[1]);
  return (
    <>
      <Panel title="What this server records" padded={false}>
        <div style={{ padding: '12px 16px 0' }}>
          <Notice>
            There are no account-level switches for recording in this release: the server's operator controls analytics, error reporting and
            tracing. The security audit log is always on.
          </Notice>
        </div>
        <Fact title="Product analytics" fact={facts.product_analytics}>
          <div className="ag-small" style={{ marginTop: 6 }}>
            Properties an event may carry: <span className="ag-mono">{facts.product_analytics.allowed_properties.join(', ')}</span>.
          </div>
          <div className="ag-small" style={{ marginTop: 4 }}>
            Recorded for your account:{' '}
            {events.length ? events.map(([name, count]) => `${EVENT_LABEL[name] ?? name} × ${count}`).join(', ') : 'nothing yet'}.
          </div>
        </Fact>
        <Fact title="Error reporting" fact={facts.error_reporting} />
        <Fact title="Request tracing" fact={facts.tracing} />
        <Fact title="Security audit log" fact={facts.audit_log}>
          <div className="ag-small" style={{ marginTop: 6 }}>Records about your actions: {facts.audit_log.your_records.toLocaleString()}.</div>
        </Fact>
        <Fact title="Server access log" fact={facts.access_log} />
      </Panel>

      <Panel title="How long data is kept">
        <KeyValue
          rows={[
            ['Runs', facts.retention.detail],
            ['Everything else', facts.retention.other_data],
          ]}
        />
      </Panel>

      <Panel title="Sharing">
        <div className="ag-small">
          {facts.published_agents === 0
            ? 'None of your agents is published. Everything you create is private to your account.'
            : `${facts.published_agents} of your agents ${facts.published_agents === 1 ? 'is' : 'are'} published as an API: anyone with that agent's key can call it. Unpublish an agent to revoke its key.`}
        </div>
      </Panel>
    </>
  );
}

function Fact({ title, fact, children }: { title: string; fact: Recording; children?: ReactNode }) {
  return (
    <div className="ag-list-row" style={{ padding: '12px 16px' }}>
      <div className="ag-row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <span style={{ fontSize: 14, fontWeight: 500, flex: 1, minWidth: 160 }}>{title}</span>
        <Pill variant={fact.enabled ? (fact.controlled_by === 'always' ? 'accent' : 'warn') : 'default'}>{fact.enabled ? 'on' : 'off'}</Pill>
        <span className="ag-small" style={{ color: tokens.muted }}>
          {fact.controlled_by === 'always' ? 'Always on' : `Set by the operator${fact.setting ? ` (${fact.setting})` : ''}`}
        </span>
      </div>
      <div className="ag-small" style={{ marginTop: 6, color: tokens.ink2 }}>{fact.detail}</div>
      {children}
    </div>
  );
}
