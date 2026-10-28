import { z } from 'zod';

export const HISTORY_KEY = 'factorymind.history.v1';
export const HISTORY_EVENT = 'factorymind:history';
export const MAX_HISTORY = 200;
export const kindLabels = {
  fault: 'Fault detection',
  optimization: 'Optimization',
  ergonomics: 'Ergonomics',
  planning: 'Capacity planning',
} as const;
const metric = z.number().finite().nonnegative().max(1e12).optional();
export const recordSchema = z
  .object({
    id: z.string().uuid(),
    createdAt: z.string().datetime(),
    kind: z.enum(['fault', 'optimization', 'ergonomics', 'planning']),
    title: z.string().trim().min(1).max(120),
    summary: z.string().max(2000),
    status: z.enum(['new', 'reviewed']),
    metrics: z
      .object({
        throughput: metric,
        energy: metric,
        ergonomics: z.number().finite().min(0).max(100).optional(),
        confidence: z.number().finite().min(0).max(100).optional(),
        goodUnits: metric,
        dailyCost: metric,
      })
      .strict(),
  })
  .strict();
export const analysisDraftSchema = recordSchema.pick({
  kind: true,
  title: true,
  summary: true,
  metrics: true,
});
const historySchema = z
  .object({
    version: z.literal(1),
    records: z.array(recordSchema).max(MAX_HISTORY),
  })
  .strict();
export type AnalysisRecord = z.infer<typeof recordSchema>;
export type AnalysisDraft = Pick<
  AnalysisRecord,
  'kind' | 'title' | 'summary' | 'metrics'
>;
export type HistoryRead = { records: AnalysisRecord[]; error?: string };
export function readHistory(storage: Pick<Storage, 'getItem'>): HistoryRead {
  try {
    const raw = storage.getItem(HISTORY_KEY);
    if (!raw) return { records: [] };
    if (raw.length > 1000000) throw new Error('too large');
    return { records: historySchema.parse(JSON.parse(raw)).records };
  } catch {
    return {
      records: [],
      error:
        'Saved reports could not be read. Export or clear browser storage before saving more reports.',
    };
  }
}
export function writeHistory(
  storage: Pick<Storage, 'setItem'>,
  records: AnalysisRecord[]
) {
  const history = historySchema.parse({ version: 1, records });
  try {
    storage.setItem(HISTORY_KEY, JSON.stringify(history));
  } catch {
    throw new Error(
      'Reports could not be saved. Browser storage may be disabled or full.'
    );
  }
}
export function saveAnalysis(
  storage: Storage,
  draft: AnalysisDraft
): AnalysisRecord {
  const current = readHistory(storage);
  if (current.error) throw new Error(current.error);
  const record = recordSchema.parse({
    ...draft,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    status: 'new',
  });
  writeHistory(storage, [record, ...current.records].slice(0, MAX_HISTORY));
  return record;
}
export function filterHistory(
  records: AnalysisRecord[],
  filters: {
    kind?: string;
    search?: string;
    since?: string;
    until?: string;
    status?: string;
  }
) {
  return records.filter(
    (record) =>
      (!filters.kind || record.kind === filters.kind) &&
      (!filters.status || record.status === filters.status) &&
      (!filters.since || record.createdAt.slice(0, 10) >= filters.since) &&
      (!filters.until || record.createdAt.slice(0, 10) <= filters.until) &&
      (!filters.search ||
        (record.title + ' ' + record.summary)
          .toLowerCase()
          .includes(filters.search.toLowerCase()))
  );
}
function csvCell(value: unknown) {
  let text = value == null ? '' : String(value);
  // Spreadsheet applications can execute formulas even inside quoted CSV fields.
  if (/^[\s]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
export function historyCsv(records: AnalysisRecord[]) {
  const headers = [
    'id',
    'created_at_utc',
    'analysis_type',
    'status',
    'title',
    'summary',
    'predicted_throughput',
    'predicted_energy_kwh',
    'ergonomics_score',
    'confidence_percent',
    'planned_good_units',
    'planned_daily_cost',
  ];
  return [
    headers,
    ...records.map((record) => [
      record.id,
      record.createdAt,
      kindLabels[record.kind],
      record.status,
      record.title,
      record.summary,
      record.metrics.throughput,
      record.metrics.energy,
      record.metrics.ergonomics,
      record.metrics.confidence,
      record.metrics.goodUnits,
      record.metrics.dailyCost,
    ]),
  ]
    .map((row) => row.map(csvCell).join(','))
    .join('\r\n');
}
