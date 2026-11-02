'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ServerReportsSection } from './workspace/reports';
import { TelemetrySection } from './workspace/telemetry';
import { OrdersSection } from './workspace/work-orders';
import { AssetsSection } from './workspace/assets';
import { WorstAssetsCard } from './workspace/asset-health';
import { CsvImportSection } from './workspace/csv-import';
import { AlertsSection } from './workspace/alerts';
import { ReliabilitySection } from './workspace/reliability';
import { SchedulesSection } from './workspace/schedules';
import { ProductionSection } from './workspace/production';
import { OeeReportSection } from './workspace/oee-report';
import { EnergyPerformanceSection } from './workspace/energy-performance';
import { InventorySection } from './workspace/inventory';
import { PurchaseOrdersSection } from './workspace/purchase-orders';
import { StockOptimisationSection } from './workspace/stock-optimisation';
import { WorkRequestsSection } from './workspace/work-requests';
import { MaintenanceCostsSection } from './workspace/maintenance-costs';
import { FailureParetoSection } from './workspace/failure-pareto';
import { MeterPlansSection } from './workspace/meter-plans';
import { WeibullSection } from './workspace/weibull';
import { TechniciansSection } from './workspace/technicians';
import { MyWorkSection } from './workspace/my-work';
import { CapacitySection } from './workspace/capacity';
import { SlaComplianceSection, SlaTargetsSection } from './workspace/sla';
import { PermitsInForceSection } from './workspace/isolation';
import { CriticalitySection } from './workspace/criticality';
import { ReliabilityGrowthSection } from './workspace/reliability-growth';
import type { Perform } from './workspace/types';

import { apiRequest, BackendRequestError } from '@/lib/api-client';
import { readHistory } from '@/lib/analysis-history';
import type {
  Alert,
  AlertRule,
  Asset,
  Craft,
  FailureCode,
  FleetHealth,
  MaintenanceSchedule,
  MeterPlan,
  Part,
  Permit,
  PurchaseOrder,
  SlaTarget,
  Technician,
  WorkOrder,
  WorkRequest,
} from '@/server/operations';
import type { ServerReport } from '@/server/reports';
import type { WorkspaceSnapshot } from '@/server/workspace-snapshot';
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
type Audit = {
  id: string;
  event: string;
  createdAt: string;
  actorName?: string | null;
};
type Summary = ReturnType<
  typeof import('@/server/operations').dashboardSummary
>;
export function ServerWorkspace() {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [orders, setOrders] = useState<WorkOrder[]>([]);
  const [reports, setReports] = useState<ServerReport[]>([]);
  const [audit, setAudit] = useState<Audit[]>([]);
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [schedules, setSchedules] = useState<MaintenanceSchedule[]>([]);
  const [parts, setParts] = useState<Part[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [workRequests, setWorkRequests] = useState<WorkRequest[]>([]);
  const [failureCodes, setFailureCodes] = useState<FailureCode[]>([]);
  const [meterPlans, setMeterPlans] = useState<MeterPlan[]>([]);
  const [crafts, setCrafts] = useState<Craft[]>([]);
  const [technicians, setTechnicians] = useState<Technician[]>([]);
  const [people, setPeople] = useState<WorkspaceSnapshot['people']>([]);
  const [myWork, setMyWork] = useState<WorkspaceSnapshot['myWork'] | null>(
    null
  );
  const [capacity, setCapacity] = useState<
    WorkspaceSnapshot['capacity'] | null
  >(null);
  const [slaTargets, setSlaTargets] = useState<SlaTarget[]>([]);
  const [permits, setPermits] = useState<Permit[]>([]);
  const [criticality, setCriticality] = useState<
    WorkspaceSnapshot['criticality'] | null
  >(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [health, setHealth] = useState<FleetHealth | null>(null);
  const [rankingHealth, setRankingHealth] = useState(false);
  const [workspace, setWorkspace] = useState<
    WorkspaceSnapshot['workspace'] | null
  >(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<ServerReport | null>(null);
  const load = useCallback(
    () => apiRequest<WorkspaceSnapshot>('/account/workspace'),
    []
  );
  const accept = useCallback((snapshot: WorkspaceSnapshot) => {
    setAssets(snapshot.assets.items);
    setOrders(snapshot.workOrders.items);
    setReports(snapshot.reports.items);
    setSummary(snapshot.summary);
    setAudit(snapshot.audit.items as Audit[]);
    setRules(snapshot.alertRules.items);
    setAlerts(snapshot.alerts.items);
    setSchedules(snapshot.maintenanceSchedules.items);
    setParts(snapshot.parts.items);
    setFailureCodes(snapshot.failureCodes?.items ?? []);
    setMeterPlans(snapshot.meterPlans?.items ?? []);
    setPurchaseOrders(snapshot.purchaseOrders?.items ?? []);
    setWorkRequests(snapshot.workRequests?.items ?? []);
    setCrafts(snapshot.crafts?.items ?? []);
    setTechnicians(snapshot.technicians?.items ?? []);
    setPeople(snapshot.people ?? []);
    setMyWork(snapshot.myWork ?? null);
    setCapacity(snapshot.capacity ?? null);
    setSlaTargets(snapshot.slaTargets?.items ?? []);
    setPermits(snapshot.permits?.items ?? []);
    setCriticality(snapshot.criticality ?? null);
    setWorkspace(snapshot.workspace);
    setSignedOut(false);
  }, []);
  const refresh = useCallback(() => load().then(accept), [load, accept]);
  const fail = useCallback((cause: unknown) => {
    if (cause instanceof BackendRequestError && cause.status === 401)
      setSignedOut(true);
    setError(
      cause instanceof Error ? cause.message : 'The backend request failed.'
    );
  }, []);
  // The ranking reads every asset's recent records, so it is loaded on its own rather
  // than with the snapshot that every change refreshes.
  const loadHealth = useCallback(
    () => apiRequest<FleetHealth>('/assets/health?limit=100'),
    []
  );
  useEffect(() => {
    let active = true;
    load()
      .then((result) => {
        if (active) accept(result);
      })
      .catch((cause) => {
        if (active) fail(cause);
      });
    loadHealth()
      .then((result) => {
        if (active) setHealth(result);
      })
      .catch((cause) => {
        if (active) fail(cause);
      });
    return () => {
      active = false;
    };
  }, [load, accept, fail, loadHealth]);
  const refreshHealth = async () => {
    setRankingHealth(true);
    setError('');
    try {
      setHealth(await loadHealth());
    } catch (cause) {
      fail(cause);
    } finally {
      setRankingHealth(false);
    }
  };
  // Planners and above hold assets:write, which configuration and permits need.
  const planner = ['owner', 'admin', 'planner'].includes(workspace?.role ?? '');
  const perform: Perform = async (run, success) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await run();
      await refresh();
      setMessage(typeof success === 'function' ? success(result) : success);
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
      {workspace && workspace.role !== 'owner' && (
        <p role="note" className="rounded border p-3 text-sm">
          You are working in {workspace.ownerName}&apos;s workspace as{' '}
          {workspace.role}. Changes are saved there and recorded under your
          name.{' '}
          <Link href="/dashboard/account" className="underline">
            Switch workspace
          </Link>
        </p>
      )}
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
          {summary && (
            <div className="grid gap-3 sm:grid-cols-3">
              {[
                ['Active critical alerts', summary.alerts.critical],
                ['Unacknowledged alerts', summary.alerts.open],
                ['Parts to reorder', summary.inventory.toReorder],
                ['Assets', summary.assets],
                ['Overdue work orders', summary.maintenance.overdue],
                ['Critical open work orders', summary.maintenance.critical],
                [
                  'Due in the next 24 hours',
                  summary.maintenance.dueNext24Hours,
                ],
                [
                  'Unscheduled open work orders',
                  summary.maintenance.unscheduled,
                ],
                [
                  'Assets without recent telemetry',
                  summary.telemetryHealth.assetsWithoutRecentSamples,
                ],
                ['Offline assets', summary.assetStatus.offline],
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
          {summary && (
            <p className="text-sm text-muted-foreground">
              Maintenance counts include open and in-progress work across your
              entire account. Recent telemetry means a sample recorded in the
              past 24 hours; retired assets and future-dated samples are
              excluded from freshness checks. These indicators describe saved
              records and do not establish machine safety or connectivity.
            </p>
          )}
          <MyWorkSection
            work={myWork}
            assets={assets}
            // Viewers read their queue; starting and completing needs work-orders:write.
            canWork={workspace?.role !== 'viewer'}
            busy={busy}
            perform={perform}
          />
          <WorstAssetsCard
            health={health}
            busy={rankingHealth}
            onRefresh={() => void refreshHealth()}
          />
          <AssetsSection
            assets={assets}
            health={health}
            // Isolation procedures are part of the asset record: assets:write.
            canManage={planner}
            busy={busy}
            perform={perform}
          />
          {workspace && workspace.role !== 'viewer' && (
            <CsvImportSection
              // Assets need assets:write (planners and above); technicians import parts.
              kinds={planner ? ['assets', 'parts'] : ['parts']}
              busy={busy}
              perform={perform}
            />
          )}
          <WorkRequestsSection
            assets={assets}
            requests={workRequests}
            // Viewers may report problems but not turn them into work orders.
            canTriage={workspace?.role !== 'viewer'}
            busy={busy}
            perform={perform}
          />
          <OrdersSection
            assets={assets}
            orders={orders}
            parts={parts}
            failureCodes={failureCodes}
            technicians={technicians}
            crafts={crafts}
            // Issuing and closing permits hands equipment over: assets:write.
            canIssuePermits={planner}
            canRecordIsolation={workspace?.role !== 'viewer'}
            busy={busy}
            perform={perform}
          />
          <PermitsInForceSection permits={permits} />
          <CriticalitySection report={criticality} />
          <TechniciansSection
            crafts={crafts}
            technicians={technicians}
            people={people}
            // Crafts and technicians are configuration: planners and above (assets:write).
            canManage={planner}
            busy={busy}
            perform={perform}
          />
          <CapacitySection
            capacity={capacity}
            // Levelling moves work orders between weeks: work-orders:write.
            canLevel={workspace?.role !== 'viewer'}
            busy={busy}
            perform={perform}
          />
          <SlaTargetsSection
            targets={slaTargets}
            // Targets are configuration: planners and above (assets:write).
            canManage={planner}
            busy={busy}
            perform={perform}
          />
          <SchedulesSection
            assets={assets}
            schedules={schedules}
            crafts={crafts}
            busy={busy}
            perform={perform}
          />
          <MeterPlansSection
            assets={assets}
            plans={meterPlans}
            crafts={crafts}
            busy={busy}
            perform={perform}
          />
          <ReliabilitySection assets={assets} />
          <SlaComplianceSection assets={assets} />
          <MaintenanceCostsSection assets={assets} />
          <FailureParetoSection assets={assets} />
          <WeibullSection
            assets={assets}
            failureCodes={failureCodes}
            busy={busy}
            perform={perform}
          />
          <ReliabilityGrowthSection
            assets={assets}
            failureCodes={failureCodes}
          />
          <InventorySection parts={parts} busy={busy} perform={perform} />
          <StockOptimisationSection
            // Viewers read the analysis; applying needs inventory:write.
            canApply={!!workspace && workspace.role !== 'viewer'}
            busy={busy}
            perform={perform}
          />
          <PurchaseOrdersSection
            orders={purchaseOrders}
            parts={parts}
            busy={busy}
            perform={perform}
          />
          <ProductionSection assets={assets} busy={busy} perform={perform} />
          <OeeReportSection assets={assets} />
          <EnergyPerformanceSection assets={assets} />
          <AlertsSection
            assets={assets}
            rules={rules}
            alerts={alerts}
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
                    {event.actorName ? ` by ${event.actorName}` : ''}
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
