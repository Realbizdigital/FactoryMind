import { beforeEach, describe, expect, it } from 'vitest';
import {
  filterHistory,
  historyCsv,
  HISTORY_KEY,
  MAX_HISTORY,
  readHistory,
  saveAnalysis,
  writeHistory,
  type AnalysisDraft,
  type AnalysisRecord,
} from './analysis-history';
const draft: AnalysisDraft = {
  kind: 'planning',
  title: 'Line A',
  summary: 'Plan for next shift',
  metrics: { goodUnits: 100, dailyCost: 12 },
};
beforeEach(() => localStorage.clear());
describe('report persistence', () => {
  it('creates a validated record with timestamp and review status', () => {
    const record = saveAnalysis(localStorage, draft);
    expect(record.status).toBe('new');
    expect(new Date(record.createdAt).toISOString()).toBe(record.createdAt);
    expect(readHistory(localStorage).records).toEqual([record]);
  });
  it('preserves the newest 200 reports', () => {
    const first = saveAnalysis(localStorage, draft);
    const records = Array.from({ length: MAX_HISTORY }, (_, index) => ({
      ...first,
      id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    }));
    writeHistory(localStorage, records);
    const latest = saveAnalysis(localStorage, { ...draft, title: 'Newest' });
    const saved = readHistory(localStorage).records;
    expect(saved).toHaveLength(MAX_HISTORY);
    expect(saved[0]).toEqual(latest);
    expect(saved.at(-1)?.id).toBe(records[MAX_HISTORY - 2].id);
  });
  it.each([
    'invalid JSON',
    '{"version":2,"records":[]}',
    '{"version":1,"records":[{"id":"invalid"}]}',
    'x'.repeat(1000001),
  ])('preserves unreadable storage instead of overwriting it', (raw) => {
    localStorage.setItem(HISTORY_KEY, raw);
    expect(readHistory(localStorage).error).toBeDefined();
    expect(() => saveAnalysis(localStorage, draft)).toThrow();
    expect(localStorage.getItem(HISTORY_KEY)).toBe(raw);
  });
  it('handles storage access denial and full quota', () => {
    expect(
      readHistory({
        getItem: () => {
          throw new Error('denied');
        },
      }).error
    ).toBeDefined();
    expect(() =>
      writeHistory(
        {
          setItem: () => {
            throw new Error('quota');
          },
        },
        []
      )
    ).toThrow('Browser storage may be disabled or full');
  });
  it.each([
    { title: ' ' },
    { metrics: { confidence: 101 } },
    { metrics: { energy: -1 } },
    { summary: 'x'.repeat(2001) },
  ])('rejects invalid records', (override) => {
    expect(() =>
      saveAnalysis(localStorage, { ...draft, ...override })
    ).toThrow();
  });
  it('can explicitly clear broken history', () => {
    localStorage.setItem(HISTORY_KEY, 'broken');
    writeHistory(localStorage, []);
    expect(readHistory(localStorage)).toEqual({ records: [] });
  });
});
describe('filters and CSV', () => {
  function records(): AnalysisRecord[] {
    const first = saveAnalysis(localStorage, draft);
    return [
      { ...first, createdAt: '2026-10-01T00:00:00.000Z', status: 'reviewed' },
      {
        ...first,
        id: crypto.randomUUID(),
        kind: 'ergonomics',
        createdAt: '2026-10-02T23:59:59.000Z',
        title: 'Bench B',
        summary: 'Inspect POSTURE',
        metrics: { ergonomics: 75 },
      },
    ];
  }
  it('combines inclusive UTC date, type, status, and case-insensitive search filters', () => {
    const result = filterHistory(records(), {
      kind: 'ergonomics',
      search: 'posture',
      since: '2026-10-02',
      until: '2026-10-02',
      status: 'new',
    });
    expect(result).toHaveLength(1);
    expect(result[0].title).toBe('Bench B');
    expect(filterHistory(records(), { since: '2026-10-03' })).toHaveLength(0);
  });
  it('exports quoted CSV with escaped quotes and explicit metric columns', () => {
    const csv = historyCsv([
      { ...records()[0], title: 'Line "A", west', summary: 'first\nsecond' },
    ]);
    expect(csv).toContain('"Line ""A"", west"');
    expect(csv).toContain('planned_good_units');
    expect(csv).toContain('"first\nsecond"');
  });
  it.each([
    '=HYPERLINK("bad")',
    '+command',
    '-command',
    '@command',
    '  =command',
    '\tcommand',
  ])('neutralizes spreadsheet formula injection: %s', (title) => {
    expect(historyCsv([{ ...records()[0], title }])).toContain(
      String.fromCharCode(34, 39) +
        title.replaceAll('"', '""') +
        String.fromCharCode(34)
    );
  });
});
