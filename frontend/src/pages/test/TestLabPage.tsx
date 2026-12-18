// Test Lab for one project (UX-12).
//
// Saved test cases with assertions. Running a case starts a fresh, real run of the agent
// (optionally an older version, or a dry run), waits for it to finish and has the server
// evaluate the assertions against that run and its events. "Run all" goes through the cases
// one at a time. Suggestions are derived from the specification by rules, never by a model.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { isApiError } from '@/api/client';
import { agents, runs } from '@/api/endpoints';
import { testCases, type Evaluation, type RunOptions, type Suggestion, type TestCase } from '@/api/operate';
import { isTerminal, type Agent, type Run } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Pill } from '@/components/primitives/Pill';
import { Toggle } from '@/components/primitives/Toggle';
import { NotRunnable, ProjectScope } from '@/components/shell/ProjectScope';
import { ConfirmDialog } from '@/components/ui/Dialog';
import { EmptyState, ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { Field, Select } from '@/components/ui/forms';
import { Page, PageHeader, RunStatusPill, Tabs } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { dateTime, RUN_STATUS_LABEL } from '@/lib/format';
import { useCapabilities } from '@/lib/session';
import {
  describeAssertion,
  draftFromCase,
  draftFromSuggestion,
  emptyDraft,
  progressCounts,
  resultSummary,
  type CaseDraft,
  type CaseProgress,
} from '@/lib/test-lab';
import { toolNamer, writingTools } from '@/lib/trace';
import { useAsync } from '@/lib/useAsync';
import { CaseEditor } from './CaseEditor';
import { ComparePanel, Verdict, type CompareSelection } from './ComparePanel';
import { SuggestionsPanel } from './SuggestionsPanel';
import './test-lab.css';

type Tab = 'cases' | 'suggestions' | 'compare';
const TABS: { id: Tab; label: string }[] = [
  { id: 'cases', label: 'Cases' },
  { id: 'suggestions', label: 'Suggestions' },
  { id: 'compare', label: 'Compare' },
];

const POLL_MS = 1000;
const SLOW_POLL_MS = 2500;

export function TestLabPage() {
  return (
    <ProjectScope section="test">
      {({ agent, reload }) =>
        agent.runnable ? (
          <TestLab key={agent.id} agent={agent} reload={reload} />
        ) : (
          <Page width={820}>
            <NotRunnable agent={agent} what="Testing" />
          </Page>
        )
      }
    </ProjectScope>
  );
}

interface EditorState {
  draft: CaseDraft;
  existing?: TestCase;
  origin?: string;
}

function TestLab({ agent, reload }: { agent: Agent; reload: () => void }) {
  const caps = useCapabilities();
  const toast = useToast();
  const spec = agent.current_version?.spec ?? null;
  const toolName = useMemo(() => toolNamer(caps.tools, spec), [caps.tools, spec]);
  const writers = useMemo(() => writingTools(caps.tools, spec), [caps.tools, spec]);
  const toolIds = useMemo(() => (spec?.tools ?? []).map((t) => t.id), [spec]);

  const [params, setParams] = useSearchParams();
  const tab = (TABS.some((t) => t.id === params.get('tab')) ? params.get('tab') : 'cases') as Tab;
  const setTab = (next: Tab) => {
    const p = new URLSearchParams(params);
    if (next === 'cases') p.delete('tab');
    else p.set('tab', next);
    setParams(p, { replace: true });
  };

  const cases = useAsync(() => testCases.list(agent.id), [agent.id]);
  const versions = useAsync(() => agents.versions(agent.id), [agent.id]);
  const [revision, setRevision] = useState(0);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [deleting, setDeleting] = useState<TestCase | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [compare, setCompare] = useState<CompareSelection>({ a: '', b: '', caseId: '' });

  // ── run options ──
  const [version, setVersion] = useState<number | null>(agent.version);
  useEffect(() => setVersion(agent.version), [agent.version]);
  const [dryRun, setDryRun] = useState(false);
  const options = (): Partial<RunOptions> => ({
    ...(version === null || version === agent.version ? { expected_version: agent.version } : { version }),
    dry_run: writers.length > 0 && dryRun,
  });

  // ── running ──
  const [progress, setProgress] = useState<Record<string, CaseProgress>>({});
  const [queue, setQueue] = useState<string[] | null>(null);
  const [mismatch, setMismatch] = useState<string | null>(null);
  const stopRef = useRef(false);
  const [stopping, setStopping] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const busy = Object.values(progress).some((p) => p.state === 'running' || p.state === 'waiting');

  const setCase = (id: string, p: CaseProgress) => alive.current && setProgress((all) => ({ ...all, [id]: p }));
  const storeResult = (id: string, runId: string, evaluation: Evaluation) =>
    cases.setData((list) => list?.map((c) => (c.id === id ? { ...c, last_run_id: runId, last_result: evaluation } : c)) ?? null);

  /** Start a fresh run of the case, wait for it to end, then evaluate it. */
  const runCase = async (c: TestCase): Promise<boolean> => {
    let run: Run;
    try {
      run = await testCases.run(agent.id, c.id, options());
    } catch (err) {
      if (isApiError(err) && err.code === 'version_mismatch') setMismatch(err.message);
      setCase(c.id, { state: 'error', message: isApiError(err) ? `${err.message} (${err.code})` : String(err) });
      return !(isApiError(err) && err.code === 'version_mismatch');
    }
    cases.setData((list) => list?.map((x) => (x.id === c.id ? { ...x, last_run_id: run.id, last_result: null } : x)) ?? null);
    setCase(c.id, { state: 'running', runId: run.id, status: run.status });
    let polls = 0;
    while (!isTerminal(run.status)) {
      await new Promise((r) => setTimeout(r, polls < 20 ? POLL_MS : SLOW_POLL_MS));
      if (!alive.current) return false;
      polls += 1;
      try {
        run = await runs.get(run.id);
      } catch (err) {
        setCase(c.id, { state: 'error', runId: run.id, message: `Lost track of the run: ${String(err instanceof Error ? err.message : err)}` });
        return true;
      }
      setCase(c.id, { state: 'running', runId: run.id, status: run.status });
    }
    try {
      const evaluation = await testCases.evaluate(agent.id, c.id, run.id);
      storeResult(c.id, run.id, evaluation);
      setCase(c.id, { state: 'done', runId: run.id, evaluation });
      setExpanded((current) => current ?? (evaluation.passed ? null : c.id));
    } catch (err) {
      setCase(c.id, { state: 'error', runId: run.id, message: isApiError(err) ? `${err.message} (${err.code})` : String(err) });
    }
    return true;
  };

  const runOne = async (c: TestCase) => {
    setMismatch(null);
    setExpanded(null);
    setQueue(null);
    await runCase(c);
  };

  const runAll = async () => {
    const list = cases.data ?? [];
    if (!list.length) return;
    setMismatch(null);
    setExpanded(null);
    stopRef.current = false;
    setStopping(false);
    const order = list.map((c) => c.id);
    setQueue(order);
    setProgress(Object.fromEntries(order.map((id) => [id, { state: 'waiting' } as CaseProgress])));
    for (const c of list) {
      if (stopRef.current || !alive.current) {
        setCase(c.id, { state: 'skipped' });
        continue;
      }
      const keepGoing = await runCase(c);
      if (!keepGoing) stopRef.current = true;
    }
    if (alive.current) {
      setStopping(false);
      toast(stopRef.current ? 'Test run stopped' : 'Test run finished');
    }
  };

  const list = cases.data ?? [];
  const counts = queue ? progressCounts(progress, queue) : null;
  const versionOptions = (versions.data ?? []).slice().sort((x, y) => y.number - x.number);

  return (
    <Page width={1180}>
      <PageHeader
        eyebrow="Operate"
        title="Test Lab"
        subtitle="Saved cases with assertions. Every run is a fresh, real run of the agent, evaluated on the server."
      />

      <Tabs value={tab} onChange={setTab} items={TABS} />

      <div style={{ marginTop: 18 }}>
        {tab === 'cases' && (
          <div className="ag-stack" style={{ gap: 14 }}>
            {!agent.connection_id && (
              <Notice tone="warn" title="Choose a model connection first">
                Test runs need a model.{' '}
                <Link to={`/projects/${agent.id}/settings`} className="ag-link">
                  Open Settings
                </Link>
              </Notice>
            )}
            {mismatch && (
              <Notice
                tone="warn"
                title="The project changed"
                action={
                  <Button size="sm" variant="ghost" onClick={() => { setMismatch(null); reload(); }}>
                    Reload project
                  </Button>
                }
              >
                {mismatch} Nothing more was started.
              </Notice>
            )}

            <div className="tl-toolbar">
              <Field label="Version" htmlFor="tl-version">
                <Select id="tl-version" value={version ?? ''} onChange={(e) => setVersion(e.target.value ? Number(e.target.value) : null)} disabled={busy}>
                  {agent.version != null && <option value={agent.version}>v{agent.version} · current</option>}
                  {versionOptions
                    .filter((v) => v.number !== agent.version)
                    .map((v) => (
                      <option key={v.id} value={v.number} disabled={!v.runnable}>
                        v{v.number} · {dateTime(v.created_at)}
                        {v.runnable ? '' : ' · cannot run'}
                      </option>
                    ))}
                </Select>
              </Field>
              {writers.length > 0 && (
                <label className="tl-dry">
                  <Toggle checked={dryRun} onChange={setDryRun} disabled={busy} label="Dry run" />
                  <span>
                    Dry run
                    <span className="ag-small"> — {writers.map(toolName).join(', ')} blocked, nothing sent, no approval asked</span>
                  </span>
                </label>
              )}
              <span className="tl-grow" />
              <Button size="sm" variant="ghost" onClick={() => setEditor({ draft: emptyDraft() })}>
                <Icon name="plus" size={12} /> New case
              </Button>
              {busy && queue ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    stopRef.current = true;
                    setStopping(true);
                  }}
                  disabled={stopping}
                >
                  <Icon name="stop" size={12} /> {stopping ? 'Stopping after this case…' : 'Stop after this case'}
                </Button>
              ) : (
                <Button size="sm" variant="primary" onClick={() => void runAll()} disabled={!list.length || busy || !agent.connection_id}>
                  <Icon name="play" size={12} /> Run all
                </Button>
              )}
            </div>
            {version !== null && version !== agent.version && (
              <div className="ag-small">Runs use version v{version}, not the current version v{agent.version}.</div>
            )}

            {counts && (
              <div className="tl-progress" role="status" aria-live="polite">
                <progress max={counts.total} value={counts.done} aria-label="Cases finished" />
                <span>
                  {counts.done} of {counts.total} done · {counts.passed} passed · {counts.failed} failed
                  {counts.errors ? ` · ${counts.errors} could not run` : ''}
                  {counts.current ? ` · running case ${counts.current}` : ''}
                </span>
              </div>
            )}

            {cases.loading && <Loading label="Loading test cases…" />}
            {cases.error && <ErrorState error={cases.error} onRetry={cases.reload} title="Couldn't load test cases" />}
            {cases.data && list.length === 0 && (
              <EmptyState
                icon="beaker"
                title="No test cases yet"
                action={
                  <div className="ag-row" style={{ gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                    <Button size="sm" variant="primary" onClick={() => setEditor({ draft: emptyDraft() })}>
                      <Icon name="plus" size={12} /> New case
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setTab('suggestions')}>
                      See suggestions
                    </Button>
                  </div>
                }
              >
                A test case is an input and what the answer must satisfy. Write one, or start from the suggestions derived from
                this agent&apos;s specification.
              </EmptyState>
            )}
            {list.length > 0 && (
              <ul className="tl-cases">
                {list.map((c) => (
                  <CaseRow
                    key={c.id}
                    agent={agent}
                    testCase={c}
                    progress={progress[c.id]}
                    expanded={expanded === c.id}
                    onToggle={() => setExpanded(expanded === c.id ? null : c.id)}
                    onRun={() => void runOne(c)}
                    runDisabled={busy || !agent.connection_id}
                    onEdit={() => setEditor({ draft: draftFromCase(c), existing: c })}
                    onDelete={() => setDeleting(c)}
                    onCompare={() => {
                      setCompare({ a: c.last_run_id ?? '', b: '', caseId: c.id });
                      setTab('compare');
                    }}
                  />
                ))}
              </ul>
            )}
          </div>
        )}

        {tab === 'suggestions' && (
          <SuggestionsPanel
            agent={agent}
            revision={revision}
            onReview={(s: Suggestion) => setEditor({ draft: draftFromSuggestion(s), origin: s.origin })}
            onSaved={(saved) => {
              cases.setData((l) => [...(l ?? []), saved]);
              setRevision((r) => r + 1);
              toast('Test case saved');
            }}
          />
        )}

        {tab === 'compare' && <ComparePanel agent={agent} cases={list} selection={compare} onChange={setCompare} />}
      </div>

      {editor && (
        <CaseEditor
          agentId={agent.id}
          initial={editor.draft}
          existing={editor.existing}
          origin={editor.origin}
          tools={toolIds}
          toolName={toolName}
          maxInput={caps.limits.max_input_chars}
          onClose={() => setEditor(null)}
          onSaved={(saved) => {
            cases.setData((l) => {
              const current = l ?? [];
              return current.some((c) => c.id === saved.id) ? current.map((c) => (c.id === saved.id ? saved : c)) : [...current, saved];
            });
            setProgress((p) => {
              const next = { ...p };
              delete next[saved.id];
              return next;
            });
            setRevision((r) => r + 1);
            setEditor(null);
            toast(editor.existing ? 'Test case updated' : 'Test case saved');
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete “${deleting.name}”?`}
          confirmLabel="Delete"
          danger
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await testCases.remove(agent.id, deleting.id);
            cases.setData((l) => l?.filter((c) => c.id !== deleting.id) ?? null);
            setRevision((r) => r + 1);
            toast('Test case deleted');
          }}
        >
          The case and its last result are removed. Runs it started stay in History.
        </ConfirmDialog>
      )}
    </Page>
  );
}

function CaseRow({
  agent,
  testCase: c,
  progress,
  expanded,
  onToggle,
  onRun,
  runDisabled,
  onEdit,
  onDelete,
  onCompare,
}: {
  agent: Agent;
  testCase: TestCase;
  progress?: CaseProgress;
  expanded: boolean;
  onToggle: () => void;
  onRun: () => void;
  runDisabled: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onCompare: () => void;
}) {
  const result = progress?.state === 'done' ? progress.evaluation : c.last_result;
  const summary = resultSummary(result);
  const running = progress?.state === 'running' ? progress : null;
  const detailsId = `tl-case-${c.id}`;
  return (
    <li className="tl-case">
      <div className="tl-case-main">
        <div style={{ minWidth: 0, flex: '1 1 16rem' }}>
          <div className="ag-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span className="ag-h4">{c.name}</span>
            {c.source === 'suggested' && <Pill>from spec</Pill>}
          </div>
          <div className="tl-case-input" title={c.input}>
            {c.input}
          </div>
          <div className="ag-small">
            {c.assertions.length} {c.assertions.length === 1 ? 'assertion' : 'assertions'}
            {result && ` · last run v${result.version ?? '–'}${result.dry_run ? ' (dry run)' : ''}, ${dateTime(result.evaluated_at)}`}
          </div>
        </div>
        <div className="tl-case-state" aria-live="polite">
          {running ? (
            <span className="ag-row" style={{ gap: 6 }}>
              <RunStatusPill status={running.status} />
              {running.status === 'waiting_for_approval' && (
                <Link to={`/run/${agent.id}?run=${encodeURIComponent(running.runId)}`} className="ag-link ag-small">
                  Decide in Run console
                </Link>
              )}
            </span>
          ) : progress?.state === 'waiting' ? (
            <Pill>queued</Pill>
          ) : progress?.state === 'skipped' ? (
            <Pill>skipped</Pill>
          ) : progress?.state === 'error' ? (
            <Pill variant="err">could not run</Pill>
          ) : (
            <Pill variant={summary.tone}>{summary.label}</Pill>
          )}
        </div>
        <div className="tl-case-actions">
          <Button size="sm" variant="ghost" onClick={onRun} disabled={runDisabled}>
            <Icon name="play" size={12} /> Run
          </Button>
          <Button size="sm" variant="quiet" onClick={onToggle} aria-expanded={expanded} aria-controls={detailsId}>
            {expanded ? 'Hide' : 'Details'}
          </Button>
          <Button size="sm" variant="quiet" iconOnly aria-label={`Edit ${c.name}`} onClick={onEdit} disabled={Boolean(running)}>
            <Icon name="edit" size={13} />
          </Button>
          <Button size="sm" variant="quiet" iconOnly aria-label={`Delete ${c.name}`} onClick={onDelete} disabled={Boolean(running)}>
            <Icon name="trash" size={13} />
          </Button>
        </div>
      </div>
      {progress?.state === 'error' && <InlineError error={progress.message} />}
      {expanded && (
        <div id={detailsId} className="tl-case-details">
          <div className="tl-case-cols">
            <div>
              <div className="ag-cap">Assertions</div>
              {result ? (
                <ul className="tl-results">
                  {result.results.map((r) => (
                    <li key={r.index}>
                      <div className="tl-result-label">{r.label}</div>
                      <Verdict passed={r.passed} evidence={r.evidence} />
                      {r.measured && <div className="ag-small">Measured: {r.measured}</div>}
                    </li>
                  ))}
                </ul>
              ) : (
                <ul className="tl-card-checks">
                  {c.assertions.map((a, i) => (
                    <li key={i}>{describeAssertion(a)}</li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <div className="ag-cap">Input</div>
              <div className="tl-pre">{c.input}</div>
              {c.notes && (
                <>
                  <div className="ag-cap" style={{ marginTop: 10 }}>Notes</div>
                  <div className="tl-pre ag-small">{c.notes}</div>
                </>
              )}
              {result && (
                <div className="ag-small" style={{ marginTop: 10 }}>
                  Run status: {RUN_STATUS_LABEL[result.run_status] ?? result.run_status} · evaluated {dateTime(result.evaluated_at)}
                </div>
              )}
            </div>
          </div>
          {(result?.run_id ?? c.last_run_id) && (
            <div className="ag-row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
              <Link to={`/history/${result?.run_id ?? c.last_run_id}`} className="ag-btn ag-btn-ghost ag-btn-sm">
                Run details
              </Link>
              <Link to={`/run/${agent.id}?run=${encodeURIComponent(result?.run_id ?? c.last_run_id ?? '')}`} className="ag-btn ag-btn-ghost ag-btn-sm">
                <Icon name="terminal" size={12} /> Open in Run console
              </Link>
              <Button size="sm" variant="ghost" onClick={onCompare}>
                <Icon name="layers" size={12} /> Compare with another run
              </Button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}
