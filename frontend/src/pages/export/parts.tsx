// Small building blocks shared by the Export center and the Runtime workspace.

import type { ReactNode } from 'react';
import type { Agent } from '@/api/types';
import { Icon, type IconName } from '@/components/icons/Icon';
import { Pill } from '@/components/primitives/Pill';
import { InlineError, Loading, Notice } from '@/components/ui/feedback';
import { Field, Select } from '@/components/ui/forms';
import { CodeBlock, CopyButton } from '@/components/ui/layout';
import { bytes, dateTime } from '@/lib/format';
import { usePrefs } from '@/lib/prefs';
import type { DownloadRecord, ShipVersion } from './useShip';
import './export.css';

export type CheckState = 'ok' | 'warn' | 'fail' | 'info';

const STATE_ICON: Record<CheckState, IconName> = { ok: 'check', warn: 'warning', fail: 'x', info: 'info' };
const STATE_LABEL: Record<CheckState, string> = { ok: 'Done', warn: 'Warning', fail: 'Blocking', info: 'Note' };

export interface CheckItem {
  state: CheckState;
  title: ReactNode;
  detail?: ReactNode;
}

export function Checklist({ items }: { items: CheckItem[] }) {
  return (
    <ul className="ag-check-list">
      {items.map((item, i) => (
        <li key={i} className="ag-check-item">
          <span className="ag-check-icon" data-state={item.state}>
            <Icon name={STATE_ICON[item.state]} size={12} />
            <span className="ag-sr-only">{STATE_LABEL[item.state]}:</span>
          </span>
          <div style={{ minWidth: 0 }}>
            <div className="ag-check-title">{item.title}</div>
            {item.detail && <div className="ag-check-detail">{item.detail}</div>}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Pick the version to export, publish or build; shows its readiness and hash. */
export function VersionPicker({ agent, ship }: { agent: Agent; ship: ShipVersion }) {
  const { developer } = usePrefs();
  const v = ship.detail.data;
  const options = ship.versions.data?.map((x) => x.number) ?? (ship.number ? [ship.number] : []);
  return (
    <div className="ag-ship-version">
      <div>
        <Field label="Version" htmlFor="ship-version">
          <Select id="ship-version" value={ship.number ?? ''} onChange={(e) => ship.setNumber(Number(e.target.value))}>
            {options.map((n) => (
              <option key={n} value={n}>
                Version {n}
                {n === agent.version ? ' (current)' : ''}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="ag-ship-version-meta">
        {ship.detail.loading && <Loading padded={false} label="Loading version…" />}
        <InlineError error={ship.detail.error} />
        {v && (
          <>
            <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
              <Pill mono>{v.spec.framework}</Pill>
              {v.runnable ? <Pill variant="ok">runs here</Pill> : <Pill variant="warn">export only</Pill>}
              {!ship.isCurrent && <Pill variant="warn">not the current version</Pill>}
              {v.runnable && (v.validation.warnings?.length ?? 0) > 0 && <Pill variant="warn">{v.validation.warnings!.length} warnings</Pill>}
              <span className="ag-small">{v.note ?? 'Created'} · {dateTime(v.created_at)}</span>
            </div>
            <div className="ag-row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <span className="ag-ship-hash" title={v.spec_hash}>
                {developer ? v.spec_hash : `${v.spec_hash.slice(0, 23)}…`}
              </span>
              {developer && <CopyButton text={v.spec_hash} label="Copy hash" />}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** The outcome of a verified download: the spec-hash check and the file's own digest. */
export function DownloadResult({ record }: { record: DownloadRecord }) {
  const { check } = record;
  const digest = record.sha256 ? (
    <div className="ag-row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
      <span className="ag-mono" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>
        file sha256 {record.sha256}
      </span>
      <CopyButton text={record.sha256} />
    </div>
  ) : (
    <div style={{ marginTop: 4 }}>This browser cannot compute the file's SHA-256 here (it needs a secure context).</div>
  );
  const where = record.savedTo ? ` to ${record.savedTo}` : '';
  if (check.state === 'match') {
    return (
      <Notice tone="ok" title={`Downloaded ${record.filename} (${bytes(record.size)})${where}`}>
        Specification hash matches version {record.version}: <span className="ag-mono">{check.expected}</span>
        {digest}
      </Notice>
    );
  }
  if (check.state === 'mismatch') {
    return (
      <Notice tone="err" title={`Hash mismatch for ${record.filename}`}>
        Version {record.version} has <span className="ag-mono">{check.expected}</span>, but the download reported{' '}
        <span className="ag-mono">{check.received}</span>. Do not use this file; download it again or report the request.
        {digest}
      </Notice>
    );
  }
  return (
    <Notice tone="warn" title={`Downloaded ${record.filename} without a hash to check`}>
      The server's response did not include X-Agent-Spec-Hash, so this file could not be matched to version {record.version}. Compare
      <span className="ag-mono"> agent.manifest.json</span> inside it with the version instead.
      {digest}
    </Notice>
  );
}

export function CodeCommands({ title, children, note }: { title: string; children: string; note?: ReactNode }) {
  return (
    <div className="ag-stack" style={{ gap: 8 }}>
      <div className="ag-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <span className="ag-cap">{title}</span>
        <CopyButton text={children} label="Copy commands" />
      </div>
      <CodeBlock maxHeight={420}>{children}</CodeBlock>
      {note && <div className="ag-small">{note}</div>}
    </div>
  );
}
