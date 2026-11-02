import type { DatabaseSync } from 'node:sqlite';
import type { WebhookEvent } from '@/lib/webhook-events';
import { onAudit } from '../../audit';
import { getAlert } from '../alerts';
import { getOrder } from '../work-orders';
import { getPart } from '../inventory';
import { getPurchaseOrder } from '../purchase-orders';
import { getWorkRequest } from '../work-requests';
import { scheduleWebhookDispatch } from './dispatcher';
import { enqueue } from './queue';

/** Payload data for each published event, read inside the recording transaction. */
const publishers: Record<
  string,
  {
    event: WebhookEvent;
    data: (
      db: DatabaseSync,
      userId: string,
      id: string,
      now: number,
      metadata: Record<string, unknown>
    ) => object;
  }
> = {
  'alert.opened': { event: 'alert.opened', data: alertData },
  'alert.reopened': { event: 'alert.reopened', data: alertData },
  // An operator returning an acknowledged alert to open is also a reopening.
  'alert.open': { event: 'alert.reopened', data: alertData },
  'alert.acknowledged': { event: 'alert.acknowledged', data: alertData },
  'alert.resolved': { event: 'alert.resolved', data: alertData },
  'work_order.created': { event: 'work_order.created', data: orderData },
  'work_order.assigned': { event: 'work_order.assigned', data: orderData },
  'work_order.completed': { event: 'work_order.completed', data: orderData },
  'work_order.sla_breached': {
    event: 'work_order.sla_breached',
    data: (db, userId, id, now, metadata) => ({
      ...orderData(db, userId, id, now),
      breach: { target: metadata.target, dueAt: metadata.dueAt },
    }),
  },
  'part.reorder_needed': {
    event: 'part.reorder_needed',
    data: (db, userId, id) => ({ part: getPart(db, userId, id) }),
  },
  'purchase_order.received': {
    event: 'purchase_order.received',
    data: (db, userId, id) => ({
      purchaseOrder: getPurchaseOrder(db, userId, id),
    }),
  },
  'work_request.created': {
    event: 'work_request.created',
    data: (db, userId, id) => ({
      workRequest: getWorkRequest(db, userId, id),
    }),
  },
};
function alertData(db: DatabaseSync, userId: string, id: string) {
  return { alert: getAlert(db, userId, id) };
}
function orderData(db: DatabaseSync, userId: string, id: string, now: number) {
  return { workOrder: getOrder(db, userId, id, now) };
}

/** Audit listener: queue a delivery for each enabled webhook subscribed to the event. */
export function publishAuditEvent(
  db: DatabaseSync,
  userId: string,
  auditEvent: string,
  resourceId: string | null,
  now: number,
  metadata: Record<string, unknown> = {}
) {
  const publisher = publishers[auditEvent];
  if (!publisher || !resourceId) return;
  const hooks = db
    .prepare(
      'SELECT id, events_json FROM webhooks WHERE user_id = ? AND enabled = 1'
    )
    .all(userId)
    .filter((row) =>
      (JSON.parse(String(row.events_json)) as string[]).includes(
        publisher.event
      )
    );
  if (!hooks.length) return;
  const data = publisher.data(db, userId, resourceId, now, metadata);
  let queued = false;
  for (const hook of hooks)
    queued =
      enqueue(
        db,
        userId,
        { id: String(hook.id) },
        publisher.event,
        data as Record<string, unknown>,
        now
      ).queued || queued;
  // Runs after the current synchronous transaction has committed (or rolled back).
  if (queued) scheduleWebhookDispatch(db);
}
onAudit(publishAuditEvent);

/** An order opened or changed with a running clock may fall due before the next wake-up. */
function wakeForSlaClock(
  db: DatabaseSync,
  userId: string,
  event: string,
  resourceId: string | null
) {
  if (
    resourceId &&
    (event === 'work_order.created' || event === 'work_order.updated') &&
    db
      .prepare(
        'SELECT 1 FROM work_orders WHERE id = ? AND user_id = ? AND (sla_response_due_at IS NOT NULL OR sla_resolution_due_at IS NOT NULL)'
      )
      .get(resourceId, userId)
  )
    scheduleWebhookDispatch(db);
}
onAudit(wakeForSlaClock);
