import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { audit } from '../../audit';
import { transaction } from '../../database';
import { ApiError, notFound } from '../../errors';
import { consumeLimits } from '../../rate-limit';
import { deliverOne, scheduleWebhookDispatch } from './dispatcher';
import { getWebhook } from './endpoints';
import { delivery, enqueue } from './queue';

export const deliveryFiltersSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    status: z.enum(['pending', 'delivered', 'failed']).optional(),
  })
  .strict();

export function listDeliveries(
  db: DatabaseSync,
  userId: string,
  webhookId: string,
  filters: z.infer<typeof deliveryFiltersSchema>
) {
  getWebhook(db, userId, webhookId);
  const status = filters.status ? ' AND status = ?' : '';
  return {
    items: db
      .prepare(
        `SELECT * FROM webhook_deliveries WHERE webhook_id = ? AND user_id = ?${status} ORDER BY created_at DESC, rowid DESC LIMIT ?`
      )
      .all(
        webhookId,
        userId,
        ...(filters.status ? [filters.status] : []),
        filters.limit
      )
      .map(delivery),
  };
}

/** Requeue a finished delivery for another round of attempts. */
export function redeliver(
  db: DatabaseSync,
  userId: string,
  webhookId: string,
  deliveryId: string,
  now = Date.now()
) {
  // Each redelivery is a real outbound request, so it has its own budget.
  consumeLimits(
    db,
    userId,
    [{ scope: 'webhook-redeliver', maximum: 30, windowMs: 600000 }],
    now
  );
  const result = transaction(db, () => {
    const hook = getWebhook(db, userId, webhookId);
    if (!hook.enabled)
      throw new ApiError(
        409,
        'WEBHOOK_DISABLED',
        'Enable the webhook before redelivering events.'
      );
    const row = db
      .prepare(
        'SELECT * FROM webhook_deliveries WHERE id = ? AND webhook_id = ? AND user_id = ?'
      )
      .get(deliveryId, webhookId, userId);
    if (!row) throw notFound();
    const old = delivery(row);
    if (old.status === 'pending')
      throw new ApiError(
        409,
        'DELIVERY_PENDING',
        'This delivery is already queued.'
      );
    const payload = old.payload as { data: Record<string, unknown> };
    const queued = enqueue(db, userId, hook, old.event, payload.data, now);
    audit(db, userId, 'webhook.redelivered', webhookId, {}, now);
    return queued;
  });
  if (result.queued) scheduleWebhookDispatch(db);
  return getDelivery(db, userId, webhookId, result.id);
}

function getDelivery(
  db: DatabaseSync,
  userId: string,
  webhookId: string,
  id: string
) {
  return delivery(
    db
      .prepare(
        'SELECT * FROM webhook_deliveries WHERE id = ? AND webhook_id = ? AND user_id = ?'
      )
      .get(id, webhookId, userId)!
  );
}

/** Queue a test event and deliver it now, returning the outcome. */
export async function testWebhook(
  db: DatabaseSync,
  userId: string,
  id: string,
  now = Date.now()
) {
  consumeLimits(
    db,
    userId,
    [{ scope: 'webhook-test', maximum: 10, windowMs: 600000 }],
    now
  );
  const queued = transaction(db, () => {
    const hook = getWebhook(db, userId, id);
    if (!hook.enabled)
      throw new ApiError(
        409,
        'WEBHOOK_DISABLED',
        'Enable the webhook before sending a test event.'
      );
    audit(db, userId, 'webhook.tested', id, {}, now);
    return enqueue(
      db,
      userId,
      hook,
      'webhook.test',
      { message: 'FactoryMind test event.' },
      now
    );
  });
  if (queued.queued) await deliverOne(db, queued.id, now);
  return getDelivery(db, userId, id, queued.id);
}
