// Compare two runs side by side: their facts, outputs and — against a chosen test case —
// their assertion results. Everything is read from the runs and their events.

import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { operate, testCases, type Evaluation, type RunTrace, type TestCase } from '@/api/operate';
import { isTerminal, type Agent } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Citations } from '@/components/run/RunTimeline';
import { EmptyState, ErrorState, InlineError, Loading } from '@/components/ui/feedback';
import { Field, Select } from '@/components/ui/forms';
import { Markdown } from '@/components/ui/Markdown';
import { Panel } from '@/components/ui/layout';
import { RUN_STATUS_LABEL, timeAgo } from '@/lib/format';
import { compareRuns } from '@/lib/test-lab';
import { useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';

export interface CompareSelection {
  a: string;
  b: string;
  caseId: string;
}

export function ComparePanel({
  agent,
  cases,
  selection,
  onChange,
}: {
  agent: Agent;
  cases: TestCase[];
  selection: CompareSelection;
  onChange: (next: CompareSelection) => void;
}) {
  const recent = useAsync(() => operate.listRuns({ agentId: agent.id, limit: 100 }), [agent.id]);
  const finished = useMemo(() => (recent.data ?? []).filter((r) => isTerminal(r.status)), [recent.data]);
  const { a, b, caseId } = selection;
  const traceA = useAsync<RunTrace | null>(() => (a ? operate.trace(a) : Promise.resolve(null)), [a]);
  const traceB = useAsync<RunTrace | null>(() => (b ? operate.trace(b) : Promise.resolve(null)), [b]);
  const checks = useAsync<[Evaluation, Evaluation] | null>(
    async () => (caseId && a && b ? Promise.all([testCases.evaluate(agent.id, caseId, a), testCases.evaluate(agent.id, caseId, b)]) : null),
    [agent.id, caseId, a, b],
  );

  if (recent.loading) return <Loading label="Loading runs…" />;
  if (recent.error) return <ErrorState error={recent.error} onRetry={recent.reload} title="Couldn't load runs" />;
  if (finished.length < 2) {
    return (
      <EmptyState icon="layers" title="Two finished runs are needed">
        Run a test case on two versions (or twice), then compare the runs here.
      </EmptyState>
    );
  }

  const option = (id: string) => {
    const r = finished.find((x) => x.id === id);
    return r ? `${timeAgo(r.created_at)} · v${r.version ?? '–'} · ${RUN_STATUS_LABEL[r.status] ?? r.status} · ${r.input.slice(0, 50)}` : id;
  };
  const runSelect = (which: 'a' | 'b', label: string) => (
    <Field label={label} htmlFor={`cmp-${which}`}>
      <Select id={`cmp-${which}`} value={selection[which]} onChange={(e) => onChange({ ...selection, [which]: e.target.value })}>
        <option value="">Choose a run…</option>
        {selection[which] && !finished.some((r) => r.id === selection[which]) && <option value={selection[which]}>{option(selection[which])}</option>}
        {finished.map((r) => (
          <option key={r.id} value={r.id}>
            {option(r.id)}
          </option>
        ))}
      </Select>
    </Field>
  );

  const rows = traceA.data && traceB.data ? compareRuns(traceA.data, traceB.data) : [];

  return (
    <div className="ag-stack" style={{ gap: 16 }}>
      <div className="tl-compare-pick">
        {runSelect('a', 'Run A')}
        {runSelect('b', 'Run B')}
        <Field label="Check against a test case" htmlFor="cmp-case" hint="Optional: evaluate both runs with the case's assertions.">
          <Select id="cmp-case" value={caseId} onChange={(e) => onChange({ ...selection, caseId: e.target.value })}>
            <option value="">No test case</option>
            {cases.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      {(traceA.loading || traceB.loading) && <Loading label="Loading the runs and their events…" />}
      <InlineError error={traceA.error ?? traceB.error} />

      {rows.length > 0 && traceA.data && traceB.data && (
        <>
          <div className="op-table-wrap">
            <table className="ag-table tl-compare">
              <caption className="ag-sr-only">Run A compared with run B</caption>
              <thead>
                <tr>
                  <th scope="col">Fact</th>
                  <th scope="col">
                    Run A · <Link to={`/history/${a}`} className="ag-link">details</Link>
                  </th>
                  <th scope="col">
                    Run B · <Link to={`/history/${b}`} className="ag-link">details</Link>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.label} className={row.differs ? 'tl-differs' : undefined}>
                    <th scope="row">
                      {row.label}
                      {row.differs && <span className="tl-differs-mark"> · differs</span>}
                    </th>
                    <td>{row.a}</td>
                    <td>{row.b}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="tl-compare-cols">
            {[traceA.data, traceB.data].map((t, i) => (
              <Panel key={t.run.id} title={`Output of run ${i === 0 ? 'A' : 'B'}`}>
                {t.run.output ? (
                  <>
                    <Markdown className="ag-answer" text={t.run.output} />
                    <Citations citations={t.run.citations} />
                  </>
                ) : (
                  <div className="ag-small">
                    No output{t.run.error ? ` — ${t.run.error.code}: ${t.run.error.message}` : ''}.
                  </div>
                )}
              </Panel>
            ))}
          </div>

          {caseId && (
            <Panel title="Assertions">
              {checks.loading && <Loading padded={false} label="Evaluating both runs…" />}
              <InlineError error={checks.error} />
              {checks.data && (
                <div className="op-table-wrap">
                  <table className="ag-table tl-compare">
                    <thead>
                      <tr>
                        <th scope="col">Assertion</th>
                        <th scope="col">Run A · {checks.data[0].passed ? 'passed' : 'failed'}</th>
                        <th scope="col">Run B · {checks.data[1].passed ? 'passed' : 'failed'}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {checks.data[0].results.map((ra, i) => {
                        const rb = checks.data?.[1].results[i];
                        return (
                          <tr key={i}>
                            <th scope="row">{ra.label}</th>
                            <td><Verdict passed={ra.passed} evidence={ra.evidence} /></td>
                            <td>{rb && <Verdict passed={rb.passed} evidence={rb.evidence} />}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          )}
        </>
      )}
    </div>
  );
}

export function Verdict({ passed, evidence }: { passed: boolean; evidence: string }) {
  return (
    <div className="tl-verdict">
      <span className="ag-row" style={{ gap: 6, color: passed ? tokens.ok : tokens.err, fontWeight: 600 }}>
        <Icon name={passed ? 'check' : 'x'} size={12} /> {passed ? 'Passed' : 'Failed'}
      </span>
      <span className="ag-small">{evidence}</span>
    </div>
  );
}
