'use client';
import { useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { Asset, Part, WorkOrder, FailureCode } from '@/server/operations';
import type { ServerReport } from '@/server/reports';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
import { OrderCostsPanel } from './order-costs';
import { OrderChecklistPanel } from './order-checklist';
import { FailureReportPanel } from './failure-report';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
export function OrdersSection({
  assets,
  orders,
  parts = [],
  failureCodes = [],
  busy,
  perform,
}: {
  assets: Asset[];
  orders: WorkOrder[];
  parts?: Part[];
  failureCodes?: FailureCode[];
  busy: boolean;
  perform: Perform;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Maintenance work orders</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            void perform(async () => {
              await apiRequest('/work-orders', {
                method: 'POST',
                body: JSON.stringify({
                  title: data.get('title'),
                  description: data.get('description'),
                  assetId: data.get('assetId') || null,
                  priority: data.get('priority'),
                  maintenanceType: data.get('maintenanceType') || null,
                  dueAt: data.get('dueAt')
                    ? new Date(String(data.get('dueAt'))).toISOString()
                    : null,
                }),
              });
              form.reset();
            }, 'Work order created.');
          }}
        >
          <div>
            <Label htmlFor="order-title">Work order title</Label>
            <Input id="order-title" name="title" required maxLength={160} />
          </div>
          <div>
            <Label htmlFor="order-asset">Related asset</Label>
            <select id="order-asset" name="assetId" className={selectClass}>
              <option value="">No specific asset</option>
              {assets.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="order-priority">Priority</Label>
            <select
              id="order-priority"
              name="priority"
              className={selectClass}
              defaultValue="medium"
            >
              {['low', 'medium', 'high', 'critical'].map((priority) => (
                <option key={priority}>{priority}</option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="order-type">Maintenance type</Label>
            <select
              id="order-type"
              name="maintenanceType"
              className={selectClass}
              defaultValue=""
            >
              <option value="">Unclassified</option>
              <option value="corrective">Corrective (repair a failure)</option>
              <option value="preventive">Preventive (planned)</option>
              <option value="inspection">Inspection</option>
            </select>
          </div>
          <div>
            <Label htmlFor="order-due">Due date and time (your timezone)</Label>
            <Input id="order-due" name="dueAt" type="datetime-local" />
          </div>
          <div>
            <Label htmlFor="order-description">Description</Label>
            <Textarea
              id="order-description"
              name="description"
              maxLength={4000}
            />
          </div>
          <Button disabled={busy}>Create work order</Button>
        </form>
        <ul className="space-y-2">
          {orders.map((order) => (
            <li key={order.id} className="space-y-2 rounded border p-3">
              <p className="font-medium">{order.title}</p>
              <p className="text-sm">
                {order.priority} priority - {order.status}
                {order.maintenanceType ? ` - ${order.maintenanceType}` : ''}
              </p>
              <p className="break-words text-sm text-muted-foreground">
                {order.description}
              </p>
              <p className="text-sm">
                {order.dueAt ? (
                  <>
                    Due:{' '}
                    <time dateTime={order.dueAt}>
                      {new Date(order.dueAt).toLocaleString()}
                    </time>
                  </>
                ) : (
                  'No deadline scheduled'
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                {(order.status === 'open'
                  ? ['in_progress', 'cancelled']
                  : order.status === 'in_progress'
                    ? ['completed', 'cancelled']
                    : ['open']
                ).map((status) => (
                  <Button
                    key={status}
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      perform(
                        () =>
                          apiRequest(`/work-orders/${order.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({
                              status,
                              version: order.version,
                            }),
                          }),
                        'Work order updated.'
                      )
                    }
                  >
                    {status === 'in_progress'
                      ? 'Start work'
                      : status === 'completed'
                        ? 'Complete'
                        : status === 'cancelled'
                          ? 'Cancel work order'
                          : 'Reopen'}
                  </Button>
                ))}
              </div>
              {order.checklist && (
                <OrderChecklistPanel
                  order={order}
                  busy={busy}
                  perform={perform}
                />
              )}
              {order.failure && (
                <FailureReportPanel
                  order={order}
                  codes={failureCodes}
                  busy={busy}
                  perform={perform}
                />
              )}
              <OrderCostsPanel
                order={order}
                parts={parts}
                busy={busy}
                perform={perform}
              />
            </li>
          ))}
        </ul>
        {!orders.length && <p>No work orders yet.</p>}
      </CardContent>
    </Card>
  );
}
