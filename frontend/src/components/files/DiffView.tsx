// Unified line diff with old and new line numbers.

import { Fragment } from 'react';
import { hunkHeader, toHunks, type LineDiff } from '@/lib/diff';
import './files.css';

export function DiffView({ diff, label, maxHeight = 560 }: { diff: LineDiff; label: string; maxHeight?: number | string }) {
  const hunks = toHunks(diff.ops, 3);
  if (!hunks.length) return <div className="ag-small">No line changes.</div>;
  return (
    <div className="ag-code ag-diff" style={{ maxHeight }} role="region" aria-label={label} tabIndex={0}>
      <table>
        <tbody>
          {hunks.map((h, i) => (
            <Fragment key={i}>
              <tr className="ag-diff-hunk">
                <td colSpan={3}>{hunkHeader(h)}</td>
              </tr>
              {h.ops.map((op, j) => (
                <tr key={j} className={op.type === 'add' ? 'ag-diff-add' : op.type === 'del' ? 'ag-diff-del' : undefined}>
                  <td className="ag-ln">{op.a ?? ''}</td>
                  <td className="ag-ln">{op.b ?? ''}</td>
                  <td className="ag-lc">
                    <span className="ag-diff-sign" aria-hidden="true">
                      {op.type === 'add' ? '+' : op.type === 'del' ? '−' : ' '}
                    </span>
                    {op.type !== 'equal' && <span className="ag-sr-only">{op.type === 'add' ? 'added: ' : 'removed: '}</span>}
                    {op.text}
                  </td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
