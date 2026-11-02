'use client';
import { apiRequest } from '@/lib/api-client';
import type { Asset, WorkOrder } from '@/server/operations';
import type { WorkspaceSnapshot } from '@/server/workspace-snapshot';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
import { planSummary } from './assignment';
import { SlaBadges } from './sla';
import { permitSummary } from './isolation';
const hours = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 2 });

/** The signed-in member's own open work in this workspace, most urgent first. */
export function MyWorkSection({
  work,
  assets,
  canWork,
  busy,
  perform,
}: {
  work: WorkspaceSnapshot['myWork'] | null;
  assets: Asset[];
  /** Whether the member's role may start and complete work orders. */
  canWork: boolean;
  busy: boolean;
  perform: Perform;
}) {
  const assetName = (id: string | null) =>
    id ? assets.find((asset) => asset.id === id)?.name : undefined;
  return (
    <Card>
      <CardHeader>
        <CardTitle>My work</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {work?.technician ? (
          <>
            <p>
              {work.technician.openOrders === 1
                ? '1 open work order'
                : `${work.technician.openOrders} open work orders`}{' '}
              assigned to you, {hours(work.technician.openEstimatedHours)} h
              estimated. Most urgent first.
            </p>
            {!work.technician.active && (
              <p role="note" className="rounded border p-3">
                Your technician record is inactive, so no new work is assigned
                to you. A planner can move this work or reactivate you.
              </p>
            )}
            {work.items.length ? (
              <ul className="space-y-2">
                {work.items.map((order) => (
                  <li key={order.id}>
                    <AssignedOrder
                      order={order}
                      assetName={assetName(order.assetId)}
                      canWork={canWork}
                      busy={busy}
                      perform={perform}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <p>Nothing is assigned to you right now.</p>
            )}
            {work.total > work.items.length && (
              <p className="text-muted-foreground">
                Showing the first {work.items.length} of {work.total}. The API
                lists the rest at /api/v1/my-work.
              </p>
            )}
          </>
        ) : (
          <p>
            You are not set up as a technician in this workspace, so no work is
            assigned to you. A planner can add you under Crafts and technicians.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function AssignedOrder({
  order,
  assetName,
  canWork,
  busy,
  perform,
}: {
  order: WorkOrder;
  assetName: string | undefined;
  canWork: boolean;
  busy: boolean;
  perform: Perform;
}) {
  const next = order.status === 'open' ? 'in_progress' : 'completed';
  return (
    <div className="space-y-1 rounded border p-3">
      <p className="break-words font-medium">{order.title}</p>
      <p>
        {[
          `${order.priority} priority`,
          order.status === 'in_progress' ? 'in progress' : 'open',
          assetName,
          planSummary(order),
          order.scheduledWeek && `week ${order.scheduledWeek}`,
        ]
          .filter(Boolean)
          .join(' - ')}
      </p>
      <SlaBadges sla={order.sla} />
      {(order.isolation?.required || order.isolation?.permit) && (
        <p>Permit to work: {permitSummary(order)}</p>
      )}
      <p>
        {order.dueAt ? (
          <>
            Due{' '}
            <time dateTime={order.dueAt}>
              {new Date(order.dueAt).toLocaleString()}
            </time>
          </>
        ) : (
          'No deadline'
        )}
      </p>
      {canWork && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() =>
            perform(
              () =>
                apiRequest(`/work-orders/${order.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify({
                    status: next,
                    version: order.version,
                  }),
                }),
              next === 'in_progress'
                ? `Work started on ${order.title}.`
                : `${order.title} completed.`
            )
          }
        >
          {next === 'in_progress' ? 'Start' : 'Complete'} {order.title}
        </Button>
      )}
    </div>
  );
}
