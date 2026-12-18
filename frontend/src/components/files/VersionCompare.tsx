// Compare two immutable versions: the specification and every generated file.
// Files are compared by content hash first; only the file being viewed is downloaded.

import { useEffect, useMemo, useState } from 'react';
import { agents } from '@/api/endpoints';
import type { Version } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Pill } from '@/components/primitives/Pill';
import { useToast } from '@/components/ui/Toast';
import { EmptyState, ErrorState, Loading, Notice } from '@/components/ui/feedback';
import { Field, Select } from '@/components/ui/forms';
import { CopyButton } from '@/components/ui/layout';
import { diffLines, unifiedDiff } from '@/lib/diff';
import { compareFileLists, VIEW_LIMITS, type ChangeStatus } from '@/lib/files';
import { fs } from '@/lib/platform';
import { useAsync } from '@/lib/useAsync';
import { DiffView } from './DiffView';
import './files.css';

const SPEC = '\u0000spec';
const STATUS_MARK: Record<ChangeStatus, string> = { added: 'A', removed: 'D', changed: 'M', same: '' };
const STATUS_LABEL: Record<ChangeStatus, string> = { added: 'added', removed: 'removed', changed: 'changed', same: 'unchanged' };

export function VersionCompare({
  agentId,
  versions,
  from,
  to,
  onChange,
}: {
  agentId: string;
  versions: Version[];
  from: number;
  to: number;
  onChange: (from: number, to: number) => void;
}) {
  const toast = useToast();
  const [selected, setSelected] = useState<string>(SPEC);
  useEffect(() => setSelected(SPEC), [from, to]);
  const left = useAsync(() => agents.files(agentId, from), [agentId, from]);
  const right = useAsync(() => agents.files(agentId, to), [agentId, to]);
  const specs = useAsync(() => Promise.all([agents.version(agentId, from), agents.version(agentId, to)]), [agentId, from, to]);

  const all = useMemo(() => (left.data && right.data ? compareFileLists(left.data, right.data) : null), [left.data, right.data]);
  const changes = useMemo(() => all?.filter((c) => c.status !== 'same') ?? null, [all]);
  const change = changes?.find((c) => c.path === selected) ?? null;

  const specDiff = useMemo(() => {
    if (!specs.data) return null;
    const [a, b] = specs.data;
    return diffLines(`${JSON.stringify(a.spec, null, 2)}\n`, `${JSON.stringify(b.spec, null, 2)}\n`);
  }, [specs.data]);

  const fileDiff = useAsync(async () => {
    if (!change) return null;
    const tooBig = (change.before?.size ?? 0) > VIEW_LIMITS.renderBytes || (change.after?.size ?? 0) > VIEW_LIMITS.renderBytes;
    if (tooBig) return { tooBig: true as const };
    const [a, b] = await Promise.all([
      change.before ? agents.file(agentId, change.path, from).then((f) => f.content) : Promise.resolve(''),
      change.after ? agents.file(agentId, change.path, to).then((f) => f.content) : Promise.resolve(''),
    ]);
    return { tooBig: false as const, diff: diffLines(a, b) };
  }, [agentId, from, to, change?.path ?? '', change?.status ?? '']);

  if (versions.length < 2) {
    return (
      <EmptyState icon="history" title="Only one version so far">
        Every saved change to the specification creates a new version. Compare versions once there are two.
      </EmptyState>
    );
  }

  const pickers = (
    <div className="ag-version-bar">
      <Field label="From" htmlFor="compare-from">
        <Select id="compare-from" value={from} onChange={(e) => onChange(Number(e.target.value), to)}>
          {versions.map((v) => (
            <option key={v.id} value={v.number}>
              Version {v.number}
            </option>
          ))}
        </Select>
      </Field>
      <Button size="sm" variant="ghost" onClick={() => onChange(to, from)} aria-label="Swap versions" title="Swap versions" style={{ marginBottom: 3 }}>
        <Icon name="refresh" size={13} />
      </Button>
      <Field label="To" htmlFor="compare-to">
        <Select id="compare-to" value={to} onChange={(e) => onChange(from, Number(e.target.value))}>
          {versions.map((v) => (
            <option key={v.id} value={v.number}>
              Version {v.number}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  );

  if (from === to) {
    return (
      <div>
        {pickers}
        <Notice>Choose two different versions to compare.</Notice>
      </div>
    );
  }

  const error = left.error ?? right.error ?? specs.error;
  const counts = {
    added: changes?.filter((c) => c.status === 'added').length ?? 0,
    removed: changes?.filter((c) => c.status === 'removed').length ?? 0,
    changed: changes?.filter((c) => c.status === 'changed').length ?? 0,
    same: (all?.length ?? 0) - (changes?.length ?? 0),
  };
  const sameSpec = specs.data ? specs.data[0].spec_hash === specs.data[1].spec_hash : null;

  const current = selected === SPEC ? specDiff : fileDiff.data && !fileDiff.data.tooBig ? fileDiff.data.diff : null;
  const pathA = selected === SPEC ? `version ${from}/spec.json` : `a/${selected}`;
  const pathB = selected === SPEC ? `version ${to}/spec.json` : `b/${selected}`;
  const patch = current ? unifiedDiff(pathA, pathB, current.ops) : '';

  return (
    <div className="ag-stack" style={{ gap: 12 }}>
      {pickers}
      {error && <ErrorState error={error} onRetry={() => { left.reload(); right.reload(); specs.reload(); }} title="Couldn't compare these versions" />}
      {!error && (!all || !specs.data) && <Loading label="Comparing…" />}
      {all && specs.data && (
        <>
          <div className="ag-row ag-small" style={{ flexWrap: 'wrap', gap: 10 }} role="status">
            <span>
              Specification {sameSpec ? 'identical' : 'changed'} · {counts.changed} files changed · {counts.added} added · {counts.removed} removed · {counts.same} unchanged
            </span>
          </div>
          <div className="ag-explorer">
            <div className="ag-explorer-side" style={{ maxHeight: 600 }}>
              <nav className="ag-explorer-tree" aria-label="Changes">
                <ul className="ag-tree">
                  <li>
                    <button type="button" className="ag-tree-row" aria-current={selected === SPEC ? 'true' : undefined} onClick={() => setSelected(SPEC)}>
                      <span className="ag-tree-status" data-status={sameSpec ? 'same' : 'changed'}>{sameSpec ? '' : 'M'}</span>
                      <span className="ag-tree-name">Specification</span>
                      {specDiff && !sameSpec && (
                        <span className="ag-tree-meta">
                          +{specDiff.added} −{specDiff.removed}
                        </span>
                      )}
                    </button>
                  </li>
                  {changes!.map((c) => (
                    <li key={c.path}>
                      <button
                        type="button"
                        className="ag-tree-row"
                        aria-current={selected === c.path ? 'true' : undefined}
                        onClick={() => setSelected(c.path)}
                        title={`${c.path} (${STATUS_LABEL[c.status]})`}
                      >
                        <span className="ag-tree-status" data-status={c.status} aria-label={STATUS_LABEL[c.status]}>
                          {STATUS_MARK[c.status]}
                        </span>
                        <span className="ag-tree-name">{c.path}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                {changes!.length === 0 && <div className="ag-small" style={{ padding: '8px 12px' }}>No generated file differs.</div>}
              </nav>
            </div>
            <div className="ag-explorer-main">
              <div className="ag-explorer-head">
                <span className="ag-explorer-path">{selected === SPEC ? 'Specification (JSON)' : selected}</span>
                {change && <Pill variant={change.status === 'added' ? 'ok' : change.status === 'removed' ? 'err' : 'warn'}>{STATUS_LABEL[change.status]}</Pill>}
                {current && (
                  <span className="ag-small">
                    +{current.added} −{current.removed}
                    {current.approximate ? ' (large change, shown as a block)' : ''}
                  </span>
                )}
                {patch && (
                  <span className="ag-row" style={{ gap: 6, marginLeft: 'auto' }}>
                    <CopyButton text={patch} label="Copy diff" />
                    <Button
                      size="sm"
                      variant="ghost"
                      style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                      onClick={async () => {
                        const name = `v${from}-v${to}-${selected === SPEC ? 'spec' : selected.split('/').pop()}.diff`;
                        await fs.saveFile(name, new TextEncoder().encode(patch), 'text/x-diff');
                        toast(`Saved ${name}`);
                      }}
                    >
                      <Icon name="download" size={12} /> .diff
                    </Button>
                  </span>
                )}
              </div>
              <div className="ag-explorer-body">
                {selected === SPEC && sameSpec && <div className="ag-small">The specifications are identical (same hash).</div>}
                {selected !== SPEC && fileDiff.loading && <Loading padded={false} label="Loading both versions…" />}
                {selected !== SPEC && fileDiff.error && <ErrorState error={fileDiff.error} onRetry={fileDiff.reload} />}
                {selected !== SPEC && fileDiff.data?.tooBig && <Notice tone="warn">This file is too large to compare here. Download both versions to compare them locally.</Notice>}
                {current && <DiffView diff={current} label={`Changes to ${selected === SPEC ? 'the specification' : selected}`} maxHeight={540} />}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
