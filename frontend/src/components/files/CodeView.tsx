// Read-only code viewer: line numbers, syntax colours and search marks.

import { Fragment, useEffect, useMemo, useRef } from 'react';
import { splitLines } from '@/lib/diff';
import { VIEW_LIMITS } from '@/lib/files';
import { findMatches, highlightLines, markTokens, type Lang, type Token } from '@/lib/highlight';
import './files.css';

export function CodeView({
  content,
  language,
  query = '',
  focusLine = null,
  maxHeight = 520,
  label,
}: {
  content: string;
  language: Lang;
  /** Text to mark on every line (case-insensitive). */
  query?: string;
  /** Line to scroll to and mark (1-based). */
  focusLine?: number | null;
  maxHeight?: number | string;
  /** Accessible name of the scrollable region. */
  label: string;
}) {
  const lines = useMemo(() => splitLines(content), [content]);
  const plain = content.length > VIEW_LIMITS.highlightBytes || lines.length > VIEW_LIMITS.highlightLines;
  const tokens = useMemo<Token[][]>(
    () => (plain ? lines.map((line) => (line ? [{ text: line, cls: null }] : [])) : highlightLines(lines, language)),
    [lines, language, plain],
  );
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = box.current;
    if (!container || !focusLine) return;
    const row = container.querySelector<HTMLElement>(`[data-line="${focusLine}"]`);
    if (!row) return;
    const offset = row.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    container.scrollTop = Math.max(0, offset - container.clientHeight / 3);
  }, [focusLine, content]);

  return (
    <div ref={box} className="ag-code ag-codeview" style={{ maxHeight }} role="region" aria-label={label} tabIndex={0}>
      {plain && <div className="ag-codeview-note">Large file ({lines.length.toLocaleString()} lines): shown without colours.</div>}
      {lines.length === 0 ? (
        <div className="ag-codeview-note">Empty file.</div>
      ) : (
        <table>
          <tbody>
            {tokens.map((line, i) => {
              const segments = markTokens(line, query ? findMatches(lines[i], query) : []);
              return (
                <tr key={i} data-line={i + 1} className={focusLine === i + 1 ? 'ag-codeview-focus' : undefined}>
                  <td className="ag-ln">{i + 1}</td>
                  <td className="ag-lc">
                    {segments.map((s, j) => {
                      const cls = [s.cls ? `ag-tk-${s.cls}` : '', s.mark ? 'ag-tk-mark' : ''].filter(Boolean).join(' ');
                      return cls ? (
                        <span key={j} className={cls}>
                          {s.text}
                        </span>
                      ) : (
                        <Fragment key={j}>{s.text}</Fragment>
                      );
                    })}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
