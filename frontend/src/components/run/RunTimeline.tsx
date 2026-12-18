// What happened during a run, in plain language. Developer mode adds arguments, raw tool
// output, model calls, statuses and token counts.

import { useState } from 'react';
import type { CatalogTool, Citation, RunEvent } from '@/api/types';
import { Icon, type IconName } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { InlineError } from '@/components/ui/feedback';
import { pendingApprovals, str, type EventData } from '@/lib/run-events';
import { toolOutcomeText } from '@/lib/trace';
import { tokens } from '@/styles/tokens';

type Data = EventData;

function toolTitle(catalog: CatalogTool[], name: string): string {
  return catalog.find((t) => t.name === name)?.title ?? name;
}

interface Row {
  key: string;
  icon: IconName;
  tone: 'muted' | 'ok' | 'warn' | 'err' | 'accent';
  title: string;
  detail?: string;
  developerOnly?: boolean;
  approval?: Data;
}

function rows(events: RunEvent[], catalog: CatalogTool[], multiTask: boolean): Row[] {
  const out: Row[] = [];
  for (const event of events) {
    const d = event.data as Data;
    const key = String(event.seq);
    switch (event.type) {
      case 'task_started':
        if (multiTask) out.push({ key, icon: 'flow', tone: 'accent', title: `${str(d.role) || 'Agent'}: ${str(d.description)}` });
        break;
      case 'model_call':
        out.push({ key, icon: 'llm', tone: 'muted', title: `Model call ${str(d.step)} · ${str(d.model)}`, developerOnly: true });
        break;
      case 'tool_call':
        out.push({ key, icon: 'tool', tone: 'muted', title: `Calls “${toolTitle(catalog, str(d.tool))}”`, detail: str(d.arguments) });
        break;
      case 'tool_result': {
        const ok = d.ok !== false;
        const name = `“${toolTitle(catalog, str(d.tool))}”`;
        const blocked = str(d.outcome) === 'blocked_dry_run' || str(d.outcome) === 'denied';
        out.push({
          key,
          icon: ok ? 'check' : 'warning',
          tone: ok ? 'ok' : blocked ? 'warn' : 'err',
          // "returned a result", "was blocked (dry run…)", "was not allowed" or "failed".
          title: toolOutcomeText(name, d),
          detail: str(d.output),
        });
        break;
      }
      case 'approval_request':
        out.push({ key, icon: 'lock', tone: 'warn', title: `Asks to use ${toolTitle(catalog, str(d.tool))}`, detail: str(d.arguments), approval: d });
        break;
      case 'approval_decision':
        out.push({
          key,
          icon: d.approved ? 'check' : 'x',
          tone: d.approved ? 'ok' : 'warn',
          title: d.approved ? 'You approved it' : `You declined it${d.reason ? `: ${str(d.reason)}` : ''}`,
        });
        break;
      case 'notice':
        out.push({ key, icon: 'info', tone: 'accent', title: str(d.message) });
        break;
      case 'status':
        out.push({ key, icon: 'dot', tone: 'muted', title: `Status: ${str(d.status)}`, developerOnly: true });
        break;
      case 'usage':
        out.push({
          key,
          icon: 'activity',
          tone: 'muted',
          title: d.measured === false ? 'Token usage not reported by the provider' : `Tokens so far: ${str(d.total_tokens)} (${str(d.prompt_tokens)} in · ${str(d.completion_tokens)} out)`,
          developerOnly: true,
        });
        break;
      case 'task_finished':
        if (multiTask) out.push({ key, icon: 'check', tone: 'ok', title: 'Step finished', detail: str(d.output) });
        break;
      case 'error':
        out.push({ key, icon: 'warning', tone: 'err', title: str(d.message) || 'The run failed', detail: str(d.code) });
        break;
      default:
        break;
    }
  }
  return out;
}

const TONE: Record<Row['tone'], string> = {
  muted: tokens.muted,
  ok: tokens.ok,
  warn: tokens.warn,
  err: tokens.err,
  accent: tokens.accent,
};

export function RunTimeline({
  events,
  catalog,
  developer,
  multiTask = false,
  canDecide = false,
  onDecide,
}: {
  events: RunEvent[];
  catalog: CatalogTool[];
  developer: boolean;
  multiTask?: boolean;
  canDecide?: boolean;
  onDecide?: (approvalId: string, approved: boolean) => Promise<unknown>;
}) {
  const pending = new Set(pendingApprovals(events).map((e) => str((e.data as Data).approval_id)));
  const visible = rows(events, catalog, multiTask).filter((row) => developer || !row.developerOnly);
  if (!visible.length) return null;
  return (
    <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
      {visible.map((row) => (
        <li key={row.key} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13 }}>
          <Icon name={row.icon} size={13} stroke={TONE[row.tone]} style={{ marginTop: 3, flexShrink: 0 }} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ color: row.tone === 'err' ? tokens.err : tokens.ink2 }}>{row.title}</div>
            {row.detail && developer && <Detail text={row.detail} />}
            {row.approval && (
              <ApprovalCard
                data={row.approval}
                open={canDecide && pending.has(str(row.approval.approval_id))}
                onDecide={onDecide}
              />
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Detail({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 160;
  return (
    <div
      className="ag-mono"
      style={{ fontSize: 11, color: tokens.muted, marginTop: 2, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
    >
      {open || !long ? text : `${text.slice(0, 160)}…`}
      {long && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          style={{ background: 'none', border: 'none', color: tokens.accent, cursor: 'pointer', fontSize: 11, padding: '0 4px' }}
        >
          {open ? 'less' : 'more'}
        </button>
      )}
    </div>
  );
}

function ApprovalCard({
  data,
  open,
  onDecide,
}: {
  data: Data;
  open: boolean;
  onDecide?: (approvalId: string, approved: boolean) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (!open || !onDecide) return null;
  const decide = async (approved: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await onDecide(str(data.approval_id), approved);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <div style={{ border: `1px solid ${tokens.warn}`, background: tokens.warnBg, padding: 12, marginTop: 6, borderRadius: tokens.radius }}>
      <div style={{ fontSize: 13, color: tokens.warnFg, marginBottom: 6 }}>
        {str(data.reason) || 'The agent wants to take an action outside this app. Nothing happens unless you approve.'}
      </div>
      <pre className="ag-mono" style={{ margin: '0 0 10px', fontSize: 11, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {JSON.stringify(data.arguments, null, 2)}
      </pre>
      <div className="ag-row">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void decide(true)}>
          Approve
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void decide(false)}>
          Decline
        </Button>
      </div>
      <InlineError error={error} />
    </div>
  );
}

export function Citations({ citations }: { citations: Citation[] }) {
  if (!citations.length) return null;
  return (
    <div style={{ marginTop: 10, borderTop: `1px solid ${tokens.border}`, paddingTop: 8 }}>
      <div className="ag-cap" style={{ marginBottom: 4 }}>Sources</div>
      <ol style={{ margin: 0, paddingLeft: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 3 }}>
        {citations.map((c) => (
          <li key={c.n} style={{ fontSize: 12, color: c.cited === false ? tokens.muted : tokens.ink2 }}>
            <span className="ag-mono">[{c.n}]</span> {c.title ?? c.ref ?? 'source'}
            {c.locator ? ` · ${c.locator}` : ''}
            {c.ref && /^https?:\/\//.test(c.ref) && (
              <a href={c.ref} target="_blank" rel="noreferrer noopener" style={{ color: tokens.accent, marginLeft: 6 }}>
                open <Icon name="external" size={10} />
              </a>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
