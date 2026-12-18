import { describe, expect, it } from 'vitest';
import { EMPTY_FILTERS, hasFilters, localDayEnd, localDayStart, readFilters, toRunQuery, writeFilters } from './history-query';

describe('history filters in the address', () => {
  it('round-trips every filter in a stable order', () => {
    const filters = { q: 'refund', agent: 'a1', status: 'failed', kind: 'test', from: '2026-12-01', to: '2026-12-18' } as const;
    const params = writeFilters(filters);
    expect(params.toString()).toBe('q=refund&agent=a1&status=failed&kind=test&from=2026-12-01&to=2026-12-18');
    expect(readFilters(params)).toEqual(filters);
  });

  it('drops values the API would reject instead of sending them', () => {
    const read = readFilters(new URLSearchParams('status=done&kind=cron&from=2026-02-30&to=yesterday&q=' + 'x'.repeat(300)));
    expect(read.status).toBe('');
    expect(read.kind).toBe('');
    expect(read.from).toBe('');
    expect(read.to).toBe('');
    expect(read.q.length).toBe(200);
  });

  it('knows when nothing is filtered', () => {
    expect(hasFilters(EMPTY_FILTERS)).toBe(false);
    expect(hasFilters({ ...EMPTY_FILTERS, q: '   ' })).toBe(false);
    expect(hasFilters({ ...EMPTY_FILTERS, kind: 'chat' })).toBe(true);
  });
});

describe('dates', () => {
  it('turns local calendar days into exact instants covering the whole day', () => {
    const start = new Date(localDayStart('2026-12-18'));
    expect([start.getFullYear(), start.getMonth(), start.getDate(), start.getHours(), start.getMinutes()]).toEqual([2026, 11, 18, 0, 0]);
    const end = new Date(localDayEnd('2026-12-31'));
    expect([end.getFullYear(), end.getMonth(), end.getDate(), end.getHours()]).toEqual([2027, 0, 1, 0]);
  });

  it('builds the API query from the filters', () => {
    const query = toRunQuery({ ...EMPTY_FILTERS, q: ' leave ', agent: 'a1', from: '2026-12-01', to: '2026-12-02' });
    expect(query.q).toBe('leave');
    expect(query.agentId).toBe('a1');
    expect(query.since).toBe(localDayStart('2026-12-01'));
    expect(query.until).toBe(localDayEnd('2026-12-02'));
    expect(toRunQuery(EMPTY_FILTERS)).toEqual({
      q: undefined,
      agentId: undefined,
      status: undefined,
      kind: undefined,
      since: undefined,
      until: undefined,
    });
  });
});
