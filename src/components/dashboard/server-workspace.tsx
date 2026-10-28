'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ServerReportsSection } from './workspace/reports';

import { TelemetrySection } from './workspace/telemetry';

import { OrdersSection } from './workspace/work-orders';

import { AssetsSection } from './workspace/assets';

import { apiRequest, BackendRequestError } from '@/lib/api-client';
import { readHistory } from '@/lib/analysis-history';
import type { Asset, WorkOrder } from '@/server/operations';
import type { ServerReport } from '@/server/reports';
import { Button } from '@/components/ui/button';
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
type Page<T> = { items: T[]; total: number };
type Usage = {
  used: number;
  maximum: number;
  remaining: number;
  resetsAt: string;
};
type Audit = { id: string; event: string; createdAt: string };
type Summary = {
  assets: number;
  openWorkOrders: number;
  reports: number;
  reportsAwaitingReview: number;
  samplesReceivedLast24Hours: number;
};
export function ServerWorkspace() {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [orders, setOrders] = useState<WorkOrder[]>([]);
  const [reports, setReports] = useState<ServerReport[]>([]);
  const [audit, setAudit] = useState<Audit[]>([]);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<ServerReport | null>(null);
  const refresh = useCallback(async () => {
    const [a, w, r, u, s, events] = await Promise.all([
      apiRequest<Page<Asset>>('/assets?limit=100'),
      apiRequest<Page<WorkOrder>>('/work-orders?limit=100'),
      apiRequest<Page<ServerReport>>('/reports?limit=100'),
      apiRequest<Usage>('/usage'),
      apiRequest<Summary>('/summary'),
      apiRequest<Page<Audit>>('/audit?limit=20'),
    ]);
    setAssets(a.items);
    setOrders(w.items);
    setReports(r.items);
    setUsage(u);
    setSummary(s);
    setAudit(events.items);
    setSignedOut(false);
  }, []);
  const fail = useCallback((cause: unknown) => {
    if (cause instanceof BackendRequestError && cause.status === 401)
      setSignedOut(true);
    setError(
      cause instanceof Error ? cause.message : 'The backend request failed.'
    );
  }, []);
  useEffect(() => {
    refresh().catch(fail);
  }, [refresh, fail]);
  const perform = async (run: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await run();
      await refresh();
      setMessage(success);
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold">Server workspace</h1>
        <p className="text-muted-foreground">
          Private account-owned operational records. These records do not
          control factory hardware. Lists show the newest 100 records; the API
          supports pagination and report export.
        </p>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {signedOut ? (
        <Link href="/dashboard/account" className="underline">
          Sign in to open your server workspace
        </Link>
      ) : (
        <>
          <div className="flex flex-wrap gap-3">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setError('');
                refresh().catch(fail);
              }}
            >
              Refresh workspace
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                perform(async () => {
                  const history = readHistory(localStorage);
                  if (history.error) throw new Error(history.error);
                  if (!history.records.length)
                    throw new Error('There are no browser reports to import.');
                  const result = await apiRequest<{
                    imported: number;
                    skipped: number;
                  }>('/reports/import', {
                    method: 'POST',
                    body: JSON.stringify({ records: history.records }),
                  });
                  return result;
                }, 'Browser reports copied to this account. Existing imported IDs were not duplicated; browser originals remain unchanged.')
              }
            >
              Copy browser reports to my account
            </Button>
            <a
              download="factorymind-server-reports.csv"
              href="/api/v1/reports/export"
              className="self-center text-sm underline"
            >
              Export all server reports as CSV
            </a>
          </div>
          <p className="text-xs text-muted-foreground">
            Copying uploads your saved browser summaries and metrics to the
            server. It never uploads camera media or sensor input files. Only
            the signed-in account can access these records.
          </p>
          {usage && (
            <p className="rounded-md border p-3">
              AI request budget: {usage.used} / {usage.maximum} today;{' '}
              {usage.remaining} remaining. Resets{' '}
              {new Date(usage.resetsAt).toLocaleString()}. Failed provider
              requests also consume the reserved budget.
            </p>
          )}
          {summary && (
            <div className="grid gap-3 sm:grid-cols-3">
              {[
                ['Assets', summary.assets],
                ['Open work orders', summary.openWorkOrders],
                ['Reports awaiting review', summary.reportsAwaitingReview],
                ['Server reports', summary.reports],
                [
                  'Samples received in 24 hours',
                  summary.samplesReceivedLast24Hours,
                ],
              ].map(([label, value]) => (
                <Card key={label}>
                  <CardContent className="p-4">
                    <p className="text-sm text-muted-foreground">{label}</p>
                    <p className="text-2xl font-semibold">{value}</p>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
          <AssetsSection assets={assets} busy={busy} perform={perform} />
          <OrdersSection
            assets={assets}
            orders={orders}
            busy={busy}
            perform={perform}
          />
          <TelemetrySection
            assets={assets}
            busy={busy}
            perform={perform}
            fail={fail}
          />
          <ServerReportsSection
            reports={reports}
            busy={busy}
            perform={perform}
            onDelete={setPendingDelete}
          />
          <Card>
            <CardHeader>
              <CardTitle>Latest audit events</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="space-y-2">
                {audit.map((event) => (
                  <li key={event.id} className="break-words text-sm">
                    <time dateTime={event.createdAt}>
                      {new Date(event.createdAt).toLocaleString()}
                    </time>{' '}
                    - {event.event}
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs text-muted-foreground">
                Audit entries identify account actions without storing
                passwords, session tokens, report text, or raw telemetry values.
              </p>
            </CardContent>
          </Card>
        </>
      )}
      <AlertDialog
        open={!!pendingDelete}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this server report?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes the account report. Export it first if
              you need a copy. A deletion audit event is retained.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep report</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const report = pendingDelete;
                setPendingDelete(null);
                if (report)
                  void perform(
                    () =>
                      apiRequest(`/reports/${report.id}`, {
                        method: 'DELETE',
                        body: JSON.stringify({ version: report.version }),
                      }),
                    'Server report deleted.'
                  );
              }}
            >
              Confirm permanent deletion
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
