'use client';
import { useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type {
  Asset,
  Craft,
  FailureCode,
  Part,
  Technician,
  WorkOrder,
} from '@/server/operations';
import type { ServerReport } from '@/server/reports';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
import { SlaBadges } from './sla';
import { OrderCostsPanel } from './order-costs';
import { OrderChecklistPanel } from './order-checklist';
import { FailureReportPanel } from './failure-report';
import { PermitPanel } from './isolation';
import { ClassBadge } from './criticality';
import {
  AssignmentPanel,
  assignmentSummary,
  technicianLabel,
  WEEK_PATTERN,
} from './assignment';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
export function OrdersSection({
  assets,
  orders,
  parts = [],
  failureCodes = [],
  technicians = [],
  crafts = [],
  canIssuePermits = false,
  canRecordIsolation = false,
  busy,
  perform,
}: {
  assets: Asset[];
  orders: WorkOrder[];
  parts?: Part[];
  failureCodes?: FailureCode[];
  technicians?: Technician[];
  crafts?: Craft[];
  /** Issue and close permits (assets:write). */
  canIssuePermits?: boolean;
  /** Record isolation points applied, verified and removed (work-orders:write). */
  canRecordIsolation?: boolean;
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
            const estimate = String(data.get('estimatedHours') ?? '');
            void perform(async () => {
              await apiRequest('/work-orders', {
                method: 'POST',
                body: JSON.stringify({
                  title: data.get('title'),
                  description: data.get('description'),
                  assetId: data.get('assetId') || null,
                  // Left out, the server takes the asset's criticality class.
                  priority: data.get('priority') || undefined,
                  maintenanceType: data.get('maintenanceType') || null,
                  dueAt: data.get('dueAt')
                    ? new Date(String(data.get('dueAt'))).toISOString()
                    : null,
                  assigneeId: data.get('assigneeId') || null,
                  craft: data.get('craft') || null,
                  estimatedHours: estimate === '' ? null : Number(estimate),
                  scheduledWeek: data.get('scheduledWeek') || null,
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
              defaultValue=""
            >
              <option value="">From the asset&apos;s criticality</option>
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
            <Label htmlFor="order-assignee">Assign to</Label>
            <select
              id="order-assignee"
              name="assigneeId"
              className={selectClass}
              defaultValue=""
            >
              <option value="">Unassigned</option>
              {technicians
                .filter((technician) => technician.active)
                .map((technician) => (
                  <option key={technician.id} value={technician.id}>
                    {technicianLabel(technician)}
                  </option>
                ))}
            </select>
          </div>
          <div>
            <Label htmlFor="order-craft">Craft needed</Label>
            <select
              id="order-craft"
              name="craft"
              className={selectClass}
              defaultValue=""
            >
              <option value="">No particular craft</option>
              {crafts
                .filter((craft) => craft.active)
                .map((craft) => (
                  <option key={craft.id}>{craft.name}</option>
                ))}
            </select>
          </div>
          <div>
            <Label htmlFor="order-estimate">Estimated hours</Label>
            <Input
              id="order-estimate"
              name="estimatedHours"
              type="number"
              min={0.01}
              max={10000}
              step="any"
            />
          </div>
          <div>
            <Label htmlFor="order-week">Scheduled week</Label>
            <Input
              id="order-week"
              name="scheduledWeek"
              type="week"
              pattern={WEEK_PATTERN}
              placeholder="2026-W46"
            />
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
              <p className="flex flex-wrap items-center gap-2 font-medium">
                {order.title}
                <ClassBadge riskClass={order.assetRiskClass ?? null} />
              </p>
              <p className="text-sm">
                {order.priority} priority - {order.status}
                {order.maintenanceType ? ` - ${order.maintenanceType}` : ''}
              </p>
              <p className="text-sm">{assignmentSummary(order)}</p>
              <SlaBadges sla={order.sla} />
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
              {(order.isolation?.required || order.isolation?.permit) && (
                <PermitPanel
                  order={order}
                  canIssue={canIssuePermits}
                  canRecord={canRecordIsolation}
                  busy={busy}
                  perform={perform}
                />
              )}
              <AssignmentPanel
                order={order}
                technicians={technicians}
                crafts={crafts}
                busy={busy}
                perform={perform}
              />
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
