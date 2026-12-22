// History: every run of the user's agents, filtered on the server.
//
// Filters live in the address (?q=&agent=&status=&kind=&from=&to=) so a view can be
// bookmarked and Back/Forward work. Search is sent to the server after a short pause.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { operate } from '@/api/operate';
import type { Run, RunStatus } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { RunTable } from '@/components/run/RunTable';
import { EmptyState, ErrorState, InlineError, Loading } from '@/components/ui/feedback';
import { Field, Select } from '@/components/ui/forms';
import { Page, PageHeader } from '@/components/ui/layout';
import { RUN_STATUS_LABEL } from '@/lib/format';
import {
  EMPTY_FILTERS,
  hasFilters,
  KIND_LABEL,
  readFilters,
  RUN_KINDS,
  RUN_STATUSES,
  toRunQuery,
  writeFilters,
  type HistoryFilters,
} from '@/lib/history-query';
import { useProjects } from '@/lib/project-context';
import { useAsync } from '@/lib/useAsync';
import './history.css';

const PAGE = 50;
const SEARCH_DELAY_MS = 350;

export function HistoryPage() {
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => readFilters(params), [params]);
  const key = writeFilters(filters).toString();
  const { projects } = useProjects();

  const update = (patch: Partial<HistoryFilters>, replace = false) =>
    setParams(writeFilters({ ...filters, ...patch }), { replace });

  // Search box: typed text goes to the address (and the server) after a pause.
  const [search, setSearch] = useState(filters.q);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  useEffect(() => setSearch((typed) => (typed.trim() === filters.q ? typed : filters.q)), [filters.q]);
  useEffect(() => {
    if (search.trim() === filtersRef.current.q) return;
    const timer = setTimeout(
      () => setParams(writeFilters({ ...filtersRef.current, q: search }), { replace: true }),
      SEARCH_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [search, setParams]);

  const [extra, setExtra] = useState<Run[]>([]);
  const [more, setMore] = useState<{ busy: boolean; done: boolean; error: unknown }>({ busy: false, done: false, error: null });
  const list = useAsync(async () => {
    setExtra([]);
    setMore({ busy: false, done: false, error: null });
    return operate.listRuns({ ...toRunQuery(filters), limit: PAGE });
  }, [key]);
  const all = [...(list.data ?? []), ...extra];

  const loadMore = async () => {
    setMore({ busy: true, done: false, error: null });
    try {
      const next = await operate.listRuns({ ...toRunQuery(filters), limit: PAGE, offset: all.length });
      setExtra((e) => [...e, ...next]);
      setMore({ busy: false, done: next.length < PAGE, error: null });
    } catch (error) {
      setMore({ busy: false, done: false, error });
    }
  };

  const filtered = hasFilters(filters);
  const dateProblem = filters.from && filters.to && filters.from > filters.to ? 'The start date is after the end date.' : null;

  return (
    <Page width={1240}>
      <PageHeader
        eyebrow="Operate"
        title="History"
        subtitle="Every run of your agents: runs, chats, tests and API calls, with their traces and measured usage."
        actions={
          <Button size="sm" variant="ghost" onClick={list.reload} disabled={list.refreshing}>
            <Icon name="refresh" size={12} /> Refresh
          </Button>
        }
      />

      <form className="hist-filters" role="search" aria-label="Filter runs" onSubmit={(e) => e.preventDefault()}>
        <div className="hist-search">
          <Field label="Search" htmlFor="hist-q" hint="Text in the input or the answer.">
            <Input
              id="hist-q"
              type="search"
              value={search}
              maxLength={200}
              placeholder="Search runs…"
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') update({ q: search }, true);
              }}
            />
          </Field>
        </div>
        <Field label="Agent" htmlFor="hist-agent">
          <Select id="hist-agent" value={filters.agent} onChange={(e) => update({ agent: e.target.value })}>
            <option value="">All agents</option>
            {(projects ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            {filters.agent && projects && !projects.some((p) => p.id === filters.agent) && (
              <option value={filters.agent}>Unknown agent</option>
            )}
          </Select>
        </Field>
        <Field label="Status" htmlFor="hist-status">
          <Select id="hist-status" value={filters.status} onChange={(e) => update({ status: e.target.value as RunStatus | '' })}>
            <option value="">All statuses</option>
            {RUN_STATUSES.map((s) => (
              <option key={s} value={s}>
                {RUN_STATUS_LABEL[s] ?? s}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Type" htmlFor="hist-kind">
          <Select id="hist-kind" value={filters.kind} onChange={(e) => update({ kind: e.target.value as HistoryFilters['kind'] })}>
            <option value="">All types</option>
            {RUN_KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="From" htmlFor="hist-from">
          <Input id="hist-from" type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => update({ from: e.target.value })} />
        </Field>
        <Field label="To" htmlFor="hist-to">
          <Input id="hist-to" type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => update({ to: e.target.value })} />
        </Field>
        {filtered && (
          <div className="hist-clear">
            <Button
              size="sm"
              variant="quiet"
              onClick={() => {
                setSearch('');
                setParams(writeFilters(EMPTY_FILTERS));
              }}
            >
              <Icon name="x" size={12} /> Clear filters
            </Button>
          </div>
        )}
      </form>
      {dateProblem && <InlineError error={dateProblem} />}

      <div className="ag-sr-only" aria-live="polite">
        {list.data ? `${all.length} ${all.length === 1 ? 'run' : 'runs'} shown` : ''}
      </div>

      {list.loading && <Loading label="Loading runs…" />}
      {list.error && <ErrorState error={list.error} onRetry={list.reload} title="Couldn't load your runs" />}
      {list.data && all.length === 0 && (
        <EmptyState
          icon="history"
          title={filtered ? 'No runs match these filters' : 'Your agent runs will appear here.'}
          action={
            filtered ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setSearch('');
                  setParams(writeFilters(EMPTY_FILTERS));
                }}
              >
                Clear filters
              </Button>
            ) : (
              <Link to="/run" className="ag-btn ag-btn-primary ag-btn-sm">
                <Icon name="play" size={13} /> Run an agent
              </Link>
            )
          }
        >
          {filtered
            ? 'Try a wider date range or another status.'
            : 'Runs appear here when you run, chat with or test an agent, or call a published one.'}
        </EmptyState>
      )}
      {all.length > 0 && <RunTable runs={all} />}
      {list.data && list.data.length >= PAGE && !more.done && (
        <div className="hist-more">
          <Button size="sm" variant="ghost" onClick={() => void loadMore()} disabled={more.busy}>
            {more.busy ? 'Loading…' : 'Load more'}
          </Button>
          <InlineError error={more.error} />
        </div>
      )}
    </Page>
  );
}
