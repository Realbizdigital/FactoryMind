/** Events an account can subscribe a webhook to, with plain-language labels. */
export const webhookEvents = [
  'alert.opened',
  'alert.reopened',
  'alert.acknowledged',
  'alert.resolved',
  'work_order.created',
  'work_order.assigned',
  'work_order.completed',
  'work_order.sla_breached',
  'part.reorder_needed',
  'purchase_order.received',
  'work_request.created',
] as const;
export type WebhookEvent = (typeof webhookEvents)[number];
export const webhookEventLabels: Record<WebhookEvent, string> = {
  'alert.opened': 'Alert opened',
  'alert.reopened': 'Alert reopened',
  'alert.acknowledged': 'Alert acknowledged',
  'alert.resolved': 'Alert resolved',
  'work_order.created': 'Work order created',
  'work_order.assigned': 'Work order assigned',
  'work_order.completed': 'Work order completed',
  'work_order.sla_breached': 'Work order missed a service-level target',
  'part.reorder_needed': 'Part needs reordering',
  'purchase_order.received': 'Purchase order received',
  'work_request.created': 'Work request reported',
};
