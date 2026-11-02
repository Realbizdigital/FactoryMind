'use client';
import { Card, CardContent } from '@/components/ui/card';

export type Summary = ReturnType<
  typeof import('@/server/operations').dashboardSummary
>;

/** The account's headline counts, with what they do and do not establish. */
export function SummaryCards({ summary }: { summary: Summary }) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          ['Active critical alerts', summary.alerts.critical],
          ['Unacknowledged alerts', summary.alerts.open],
          ['Parts to reorder', summary.inventory.toReorder],
          ['Assets', summary.assets],
          ['Overdue work orders', summary.maintenance.overdue],
          ['Critical open work orders', summary.maintenance.critical],
          ['Due in the next 24 hours', summary.maintenance.dueNext24Hours],
          ['Unscheduled open work orders', summary.maintenance.unscheduled],
          [
            'Assets without recent telemetry',
            summary.telemetryHealth.assetsWithoutRecentSamples,
          ],
          ['Offline assets', summary.assetStatus.offline],
          ['Open work orders', summary.openWorkOrders],
          ['Reports awaiting review', summary.reportsAwaitingReview],
          ['Server reports', summary.reports],
          ['Samples received in 24 hours', summary.samplesReceivedLast24Hours],
        ].map(([label, value]) => (
          <Card key={label}>
            <CardContent className="p-4">
              <p className="text-sm text-muted-foreground">{label}</p>
              <p className="text-2xl font-semibold">{value}</p>
            </CardContent>
          </Card>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">
        Maintenance counts include open and in-progress work across your entire
        account. Recent telemetry means a sample recorded in the past 24 hours;
        retired assets and future-dated samples are excluded from freshness
        checks. These indicators describe saved records and do not establish
        machine safety or connectivity.
      </p>
    </>
  );
}
