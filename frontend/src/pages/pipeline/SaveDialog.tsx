// Review and save the draft as a new immutable version.
//
// The dialog shows the content hash of exactly what is being reviewed (computed here the way
// the engine computes it). The server validates the spec again and stores it as a new
// version; its hash is then compared with the reviewed one and the result is shown as is.

import { useMemo, useState } from 'react';
import type { Spec, VersionDetail } from '@/api/types';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { Dialog } from '@/components/ui/Dialog';
import { InlineError, Notice } from '@/components/ui/feedback';
import { Field } from '@/components/ui/forms';
import { CopyButton } from '@/components/ui/layout';
import { canonicalJson } from '@/lib/graph/canonical';
import { changeSummary, diffStats, foldDiff, lineDiff } from '@/lib/graph/diff';
import { shortHash } from './labels';
import { useSpecHash } from './useSpecHash';

export function HashText({ hash, developer }: { hash: string | null | undefined; developer: boolean }) {
  if (!hash) return <span className="ag-small">not available</span>;
  return (
    <span className="ag-row" style={{ gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
      <span className="ag-mono" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>{developer ? hash : shortHash(hash)}</span>
      {developer && <CopyButton text={hash} />}
    </span>
  );
}

export function SpecDiff({ before, after }: { before: Spec; after: Spec }) {
  const lines = useMemo(() => lineDiff(canonicalJson(before), canonicalJson(after)), [before, after]);
  const rows = foldDiff(lines, 3);
  const stats = diffStats(lines);
  return (
    <div className="ag-stack" style={{ gap: 6 }}>
      <div className="ag-small">
        Canonical JSON of the saved version and the draft: <span className="pl-diff-add-text">+{stats.added}</span> / <span className="pl-diff-del-text">−{stats.removed}</span> lines
      </div>
      <pre className="pl-diff ag-mono" aria-label="Specification changes">
        {stats.added + stats.removed === 0 && <span className="pl-diff-same">No differences.</span>}
        {stats.added + stats.removed > 0 &&
          rows.map((row, i) =>
            row.type === 'skip' ? (
              <span key={i} className="pl-diff-skip">⋯ {row.count} unchanged {row.count === 1 ? 'line' : 'lines'}{'\n'}</span>
            ) : (
              <span key={i} className={`pl-diff-${row.type}`}>
                {row.type === 'add' ? '+ ' : row.type === 'del' ? '− ' : '  '}
                {row.text}
                {'\n'}
              </span>
            ),
          )}
      </pre>
    </div>
  );
}

export interface SaveResult {
  version: number;
  previous: number;
  storedHash: string | null;
  reviewedHash: string | null;
  unchanged: boolean;
}

export function SaveDialog({
  base,
  draft,
  developer,
  warnings,
  busy,
  error,
  onSave,
  onClose,
}: {
  base: VersionDetail;
  draft: Spec;
  developer: boolean;
  warnings: number;
  busy: boolean;
  error: unknown;
  onSave: (note: string, reviewedHash: string | null) => void;
  onClose: () => void;
}) {
  const [note, setNote] = useState('');
  const { hash, ready } = useSpecHash(draft);
  const changes = changeSummary(base.spec, draft);
  return (
    <Dialog
      title="Save as a new version"
      onClose={busy ? () => {} : onClose}
      width={developer ? 860 : 560}
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={onClose} disabled={busy}>
            Keep editing
          </Button>
          <Button size="sm" variant="primary" onClick={() => onSave(note.trim(), hash)} disabled={busy || !ready}>
            {busy ? 'Validating and saving…' : 'Save new version'}
          </Button>
        </>
      }
    >
      <div className="ag-stack">
        <p className="ag-body" style={{ margin: 0 }}>
          The server checks the specification again and stores it as a new version after version {base.number}. Earlier versions are kept unchanged,
          and runs and exports name the version they used.
        </p>
        {changes.length > 0 && (
          <ul className="ag-small" style={{ margin: 0, paddingLeft: 18 }}>
            {changes.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        <dl className="pl-hashes">
          <dt>Saved version {base.number}</dt>
          <dd>
            <HashText hash={base.spec_hash} developer={developer} />
          </dd>
          <dt>Draft you are reviewing</dt>
          <dd>{ready ? <HashText hash={hash} developer={developer} /> : <span className="ag-small">computing…</span>}</dd>
        </dl>
        {ready && !hash && (
          <div className="ag-small">This browser cannot compute SHA-256 here (it needs a secure connection), so the stored hash will be shown without a comparison.</div>
        )}
        {warnings > 0 && (
          <Notice tone="warn">
            {warnings} {warnings === 1 ? 'warning' : 'warnings'} in the validation panel. You can save, but check {warnings === 1 ? 'it' : 'them'} first.
          </Notice>
        )}
        <Field label="Note (optional)" htmlFor="pl-save-note" hint="Shown in the version history.">
          <Input id="pl-save-note" value={note} maxLength={280} placeholder="Edited in Pipeline" onChange={(e) => setNote(e.target.value)} />
        </Field>
        {developer && <SpecDiff before={base.spec} after={draft} />}
        <InlineError error={error} />
      </div>
    </Dialog>
  );
}
