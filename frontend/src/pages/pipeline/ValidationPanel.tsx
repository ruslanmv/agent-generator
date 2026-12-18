// Problems in the draft, found by the same rules the server applies. Errors block saving;
// warnings do not. Selecting a problem selects the node it is about.

import { Icon } from '@/components/icons/Icon';
import type { Issue } from '@/lib/graph/validate';

export function ValidationPanel({
  issues,
  open,
  onToggle,
  onPick,
}: {
  issues: Issue[];
  open: boolean;
  onToggle: () => void;
  onPick: (issue: Issue) => void;
}) {
  const errors = issues.filter((i) => i.level === 'error');
  const warnings = issues.filter((i) => i.level === 'warning');
  const summary =
    issues.length === 0
      ? 'No problems found'
      : [errors.length ? `${errors.length} ${errors.length === 1 ? 'error' : 'errors'}` : '', warnings.length ? `${warnings.length} ${warnings.length === 1 ? 'warning' : 'warnings'}` : '']
          .filter(Boolean)
          .join(' · ');
  const tone = errors.length ? 'is-err' : warnings.length ? 'is-warn' : 'is-ok';
  return (
    <section className="pl-validation" aria-label="Validation">
      <button type="button" className="pl-validation-head" onClick={onToggle} aria-expanded={open} aria-controls="pl-validation-list">
        <Icon name={issues.length ? 'warning' : 'check'} size={14} className={`pl-validation-icon ${tone}`} />
        <span className="ag-h4">Validation</span>
        <span className={`pl-validation-summary ${tone}`} role="status" aria-live="polite">
          {summary}
        </span>
        <span className="ag-small ag-grow ag-hide-mobile" style={{ textAlign: 'right' }}>
          {errors.length ? 'Fix errors to save. ' : ''}The server checks again when you save.
        </span>
        <Icon name={open ? 'chev-d' : 'chev-r'} size={14} />
      </button>
      {open && issues.length > 0 && (
        <ul id="pl-validation-list" className="pl-validation-list">
          {[...errors, ...warnings].map((issue, i) => (
            <li key={`${issue.code}-${issue.target ?? ''}-${i}`}>
              <button type="button" className={`pl-issue ${issue.level === 'error' ? 'is-err' : 'is-warn'}`} onClick={() => onPick(issue)} disabled={!issue.target}>
                <Icon name="warning" size={12} />
                <span className="pl-issue-level">{issue.level === 'error' ? 'Error' : 'Warning'}</span>
                <span className="ag-grow">{issue.message}</span>
                {issue.target && <span className="ag-small">Show</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
