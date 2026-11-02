import { afterEach, beforeEach, expect, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { configureWebhookDispatch } from './operations';
import type { WebhookRequest } from './webhook-transport';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
export let sent: WebhookRequest[];
let restore: () => void;
/** A fresh backend per test; webhook deliveries are captured in `sent`, not delivered. */
export function setupPurchaseOrderFixture() {
  beforeEach(async () => {
    fixture = await backendFixture();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    sent = [];
    restore = configureWebhookDispatch({
      automatic: false,
      transport: async (request) => {
        sent.push(request);
        return { status: 204 };
      },
    });
  });
  afterEach(() => {
    restore();
    fixture.db.close();
    vi.restoreAllMocks();
  });
}

type Order = {
  id: string;
  number: string;
  version: number;
  lines: { id: string }[];
};
export async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
export async function refused(
  response: Response | Promise<Response>,
  status: number,
  code?: string
) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBe(status);
  const error = (await value.json()).error;
  if (code) expect(error.code).toBe(code);
  return error as { code: string; message: string };
}
export const send = (
  path: string,
  body: unknown,
  method = 'POST',
  cookie?: string
) => fixture.request(path, { method, body, cookie });
export const part = (body: Record<string, unknown> = {}, cookie?: string) =>
  data(
    send(
      '/parts',
      { sku: 'BRG-6204', name: 'Bearing 6204', ...body },
      'POST',
      cookie
    )
  );
export const readPart = (id: string) => data(fixture.request('/parts/' + id));
export const move = (id: string, body: unknown) =>
  data(send('/parts/' + id + '/transactions', body));
export const adjust = (id: string, quantity: number) =>
  move(id, { kind: 'adjust', quantity, note: 'Count' });
export const create = (
  lines: unknown[],
  extra: Record<string, unknown> = {},
  cookie?: string
) =>
  send(
    '/purchase-orders',
    { supplier: 'Acme Bearings', lines, ...extra },
    'POST',
    cookie
  );
export const draft = (lines: unknown[], extra: Record<string, unknown> = {}) =>
  data(create(lines, extra));
export const patch = (order: Order, body: Record<string, unknown>) =>
  send(
    '/purchase-orders/' + order.id,
    { version: order.version, ...body },
    'PATCH'
  );
export const place = (order: Order) =>
  data(patch(order, { status: 'ordered' }));
export const receive = (
  order: Order,
  lines: { lineId: string; quantity: number }[],
  extra: Record<string, unknown> = {}
) =>
  send(`/purchase-orders/${order.id}/receipts`, {
    lines,
    version: order.version,
    ...extra,
  });
export const ordered = async (
  partId: string,
  quantity: number,
  unitCost?: number
) => place(await draft([{ partId, quantity, unitCost }]));
export const events = async () =>
  (await data(fixture.request('/audit?limit=100'))).items.map(
    (item: { event: string }) => item.event
  );
export const count = (list: string[], event: string) =>
  list.filter((item) => item === event).length;
