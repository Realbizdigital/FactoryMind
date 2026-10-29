'use client';
import { useMemo, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  filterHistory,
  historyCsv,
  HISTORY_EVENT,
  HISTORY_KEY,
  kindLabels,
  readHistory,
  writeHistory,
  type AnalysisRecord,
} from '@/lib/analysis-history';
const selectStyle = 'h-10 w-full rounded-md border bg-background px-3 text-sm';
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
  const [filters, setFilters] = useState({
    kind: '',
    status: '',
    search: '',
    since: '',
    until: '',
  });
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
            try {
              const url = URL.createObjectURL(
                new Blob(['\uFEFF' + historyCsv(visible)], {
                  type: 'text/csv;charset=utf-8;',
                })
              );
              const anchor = document.createElement('a');
              anchor.href = url;
              anchor.download = demo
                ? 'factorymind-sample-reports.csv'
                : 'factorymind-reports.csv';
              anchor.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            } catch {
              setError('The report could not be downloaded in this browser.');
            }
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
      <div className="grid gap-4 md:grid-cols-3">
        <div>
          <Label htmlFor="report-search">Search reports</Label>
          <Input
            id="report-search"
            value={filters.search}
            onChange={(event) =>
              setFilters({ ...filters, search: event.target.value })
            }
          />
        </div>
        <div>
          <Label htmlFor="report-type">Analysis type</Label>
          <select
            id="report-type"
            className={selectStyle}
            value={filters.kind}
            onChange={(event) =>
              setFilters({ ...filters, kind: event.target.value })
            }
          >
            <option value="">All types</option>
            {Object.entries(kindLabels).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="report-status">Review status</Label>
          <select
            id="report-status"
            className={selectStyle}
            value={filters.status}
            onChange={(event) =>
              setFilters({ ...filters, status: event.target.value })
            }
          >
            <option value="">All statuses</option>
            <option value="new">Awaiting review</option>
            <option value="reviewed">Reviewed</option>
          </select>
        </div>
        <div>
          <Label htmlFor="report-from">From date (UTC)</Label>
          <Input
            id="report-from"
            type="date"
            value={filters.since}
            onChange={(event) =>
              setFilters({ ...filters, since: event.target.value })
            }
          />
        </div>
        <div>
          <Label htmlFor="report-to">Through date (UTC)</Label>
          <Input
            id="report-to"
            type="date"
            value={filters.until}
            onChange={(event) =>
              setFilters({ ...filters, until: event.target.value })
            }
          />
        </div>
        <Button
          variant="ghost"
          className="self-end"
          onClick={() =>
            setFilters({
              kind: '',
              status: '',
              search: '',
              since: '',
              until: '',
            })
          }
        >
          Reset filters
        </Button>
      </div>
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
          <Card key={record.id}>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="text-lg">{record.title}</CardTitle>
                <span className="text-sm">
                  {record.status === 'reviewed'
                    ? 'Reviewed'
                    : 'Awaiting review'}
                </span>
              </div>
              <p className="text-sm text-muted-foreground">
                {kindLabels[record.kind]} -{' '}
                <time dateTime={record.createdAt}>
                  {new Date(record.createdAt).toLocaleString()}
                </time>
              </p>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="whitespace-pre-wrap break-words text-sm">
                {record.summary}
              </p>
              <dl className="flex flex-wrap gap-4 text-sm">
                {Object.entries(record.metrics).map(([key, value]) => (
                  <div key={key}>
                    <dt className="text-muted-foreground">
                      {
                        {
                          throughput: 'Predicted throughput',
                          energy: 'Energy (kWh)',
                          ergonomics: 'Ergonomics / 100',
                          confidence: 'Confidence (%)',
                          goodUnits: 'Planned good units',
                          dailyCost: 'Planned daily cost',
                        }[key]
                      }
                    </dt>
                    <dd className="font-medium">{value?.toLocaleString()}</dd>
                  </div>
                ))}
              </dl>
              {!demo && (
                <div className="flex gap-3">
                  <Button
                    variant="outline"
                    onClick={() =>
                      mutate((current) =>
                        current.map((item) =>
                          item.id === record.id
                            ? {
                                ...item,
                                status:
                                  item.status === 'new' ? 'reviewed' : 'new',
                              }
                            : item
                        )
                      )
                    }
                  >
                    {record.status === 'new'
                      ? 'Mark reviewed'
                      : 'Reopen review'}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => setPendingDelete(record.id)}
                  >
                    Delete report
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingDelete === 'all'
                ? 'Clear all saved reports?'
                : 'Delete this report?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              This removes browser-stored summaries permanently. Export reports
              first if you need a copy.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                mutate(
                  (current) =>
                    pendingDelete === 'all'
                      ? []
                      : current.filter((record) => record.id !== pendingDelete),
                  pendingDelete === 'all'
                );
                setPendingDelete(null);
              }}
            >
              Confirm deletion
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
