'use client';
import { useMemo, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  filterHistory,
  HISTORY_EVENT,
  HISTORY_KEY,
  readHistory,
  writeHistory,
  type AnalysisRecord,
} from '@/lib/analysis-history';
import { downloadReportsCsv } from './reports-export';
import { ReportsDeleteDialog } from './reports-delete-dialog';
import { ReportCard } from './report-card';
import { emptyFilters, ReportFilters } from './reports-filters';
function samples(): AnalysisRecord[] {
  return [
    {
      kind: 'ergonomics',
      title: 'Sample: packaging review',
      summary:
        'Illustrative posture review. Adjust work height and schedule task rotation.',
      metrics: { ergonomics: 76 },
    },
    {
      kind: 'optimization',
      title: 'Sample: energy scenario',
      summary: 'Illustrative prediction only. Reduce idle conveyor operation.',
      metrics: { energy: 42, throughput: 120, ergonomics: 88 },
    },
    {
      kind: 'fault',
      title: 'Sample: motor inspection',
      summary:
        'Illustrative maintenance recommendation. Inspect bearing vibration.',
      metrics: { confidence: 84 },
    },
  ].map((item, index) => ({
    ...item,
    kind: item.kind as AnalysisRecord['kind'],
    id: crypto.randomUUID(),
    status: 'new',
    createdAt: new Date(Date.now() - index * 86400000).toISOString(),
  }));
}
const unavailable = Symbol('storage-unavailable');
function historySnapshot() {
  try {
    return window.localStorage.getItem(HISTORY_KEY) || '';
  } catch {
    return unavailable;
  }
}
function subscribeHistory(changed: () => void) {
  const storage = (event: StorageEvent) => {
    if (event.key === HISTORY_KEY || event.key === null) changed();
  };
  window.addEventListener('storage', storage);
  window.addEventListener(HISTORY_EVENT, changed);
  return () => {
    window.removeEventListener('storage', storage);
    window.removeEventListener(HISTORY_EVENT, changed);
  };
}
const serverSnapshot = () => null;
export function Reports() {
  const [sampleRecords, setRecords] = useState<AnalysisRecord[]>([]);
  const [mutationError, setError] = useState('');
  const [demo, setDemo] = useState(false);
  const [filters, setFilters] = useState(emptyFilters);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const snapshot = useSyncExternalStore(
    subscribeHistory,
    historySnapshot,
    serverSnapshot
  );
  const stored = useMemo(
    () =>
      snapshot === unavailable
        ? {
            records: [],
            error: 'Browser storage is unavailable. Reports cannot be loaded.',
          }
        : readHistory({ getItem: () => snapshot }),
    [snapshot]
  );
  const records = demo ? sampleRecords : stored.records;
  const loaded = demo || snapshot !== null;
  const error = mutationError || (demo ? '' : stored.error) || '';
  const mutate = (
    change: (current: AnalysisRecord[]) => AnalysisRecord[],
    reset = false
  ) => {
    try {
      const current = readHistory(window.localStorage);
      if (current.error && !reset) throw new Error(current.error);
      const next = change(current.records);
      writeHistory(window.localStorage, next);
      setError('');
      window.dispatchEvent(new Event(HISTORY_EVENT));
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Reports could not be updated.'
      );
    }
  };
  const invalidDates =
    !!filters.since && !!filters.until && filters.since > filters.until;
  const visible = invalidDates ? [] : filterHistory(records, filters);
  const ergonomics = visible.flatMap((record) =>
    record.metrics.ergonomics === undefined ? [] : [record.metrics.ergonomics]
  );
  const average = ergonomics.length
    ? (
        ergonomics.reduce((sum, value) => sum + value, 0) / ergonomics.length
      ).toFixed(1)
    : 'N/A';
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold">Analytics &amp; Reporting</h1>
        <p className="text-muted-foreground">
          Review saved analysis summaries, track follow-up, and export filtered
          reports. Stored in this browser only; no media is retained.
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        <Button
          variant="outline"
          onClick={() => {
            if (demo) {
              setDemo(false);
              setError('');
            } else {
              setRecords(samples());
              setError('');
              setDemo(true);
            }
          }}
        >
          {demo ? 'Show my reports' : 'Show sample reports'}
        </Button>
        <Button
          disabled={!visible.length}
          onClick={() => {
            if (
              !downloadReportsCsv(
                visible,
                demo
                  ? 'factorymind-sample-reports.csv'
                  : 'factorymind-reports.csv'
              )
            )
              setError('The report could not be downloaded in this browser.');
          }}
        >
          Export filtered CSV
        </Button>
        <Button
          variant="destructive"
          disabled={demo || (!records.length && !error)}
          onClick={() => setPendingDelete('all')}
        >
          Clear saved reports
        </Button>
      </div>
      {demo && (
        <p role="status" className="rounded-md border border-amber-500 p-3">
          Sample data - these reports are fictional and are not saved to your
          history.
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        {[
          ['Matching reports', visible.length],
          [
            'Awaiting review',
            visible.filter((record) => record.status === 'new').length,
          ],
          ['Average ergonomics score', average],
        ].map(([label, value]) => (
          <Card key={label}>
            <CardHeader>
              <CardTitle className="text-sm">{label}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-3xl font-semibold">{value}</p>
            </CardContent>
          </Card>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Scores summarize saved predictions and assessments, not measured
        production outcomes. The ergonomics average includes {ergonomics.length}{' '}
        matching scored reports; other analysis types are excluded.
      </p>
      <ReportFilters filters={filters} onChange={setFilters} />
      {invalidDates && (
        <p role="alert" className="text-destructive">
          The from date must be on or before the through date.
        </p>
      )}
      <p role="status" className="text-sm text-muted-foreground">
        {loaded
          ? `${visible.length} matching reports`
          : 'Loading saved reports...'}
      </p>
      {loaded && !visible.length && !error && (
        <Card>
          <CardContent className="space-y-3 p-6">
            <p>
              {records.length
                ? 'No reports match these filters.'
                : 'No saved reports yet. Save a successful analysis or a capacity plan to start your history.'}
            </p>
            <Link href="/dashboard/planning" className="underline">
              Create a capacity plan
            </Link>
          </CardContent>
        </Card>
      )}
      <div className="space-y-4">
        {visible.map((record) => (
          <ReportCard
            key={record.id}
            record={record}
            readOnly={demo}
            onToggleReview={() =>
              mutate((current) =>
                current.map((item) =>
                  item.id === record.id
                    ? {
                        ...item,
                        status: item.status === 'new' ? 'reviewed' : 'new',
                      }
                    : item
                )
              )
            }
            onDelete={() => setPendingDelete(record.id)}
          />
        ))}
      </div>
      <ReportsDeleteDialog
        pending={pendingDelete}
        onCancel={() => setPendingDelete(null)}
        onConfirm={(target) => {
          mutate(
            (current) =>
              target === 'all'
                ? []
                : current.filter((record) => record.id !== target),
            target === 'all'
          );
          setPendingDelete(null);
        }}
      />
    </div>
  );
}
