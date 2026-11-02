import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { alertHelpers } from '@/test/alert-helpers';
import { configureWebhookDispatch } from './operations';
import type { WebhookRequest } from './webhook-transport';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
export let sent: WebhookRequest[];
let reply: (request: WebhookRequest) => Promise<{ status: number }>;
let restore: () => void;
/** A fresh backend per test; deliveries go to `sent`, answered by `respondWith` (204 by default). */
export function setupWebhookFixture() {
  beforeEach(async () => {
    fixture = await backendFixture();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    sent = [];
    reply = async () => ({ status: 204 });
    restore = configureWebhookDispatch({
      automatic: false,
      transport: (request) => {
        sent.push(request);
        return reply(request);
      },
    });
  });
  afterEach(() => {
    restore();
    fixture.db.close();
    vi.restoreAllMocks();
  });
}
/** Answer the deliveries that follow with `next` instead of 204. */
export const respondWith = (next: typeof reply) => {
  reply = next;
};
/** Replace the dispatch settings for the rest of the test; they are restored after it. */
export const reconfigureDispatch = (
  changes: Parameters<typeof configureWebhookDispatch>[0]
) => {
  restore();
  restore = configureWebhookDispatch(changes);
};
export const { asset, rule, ingest } = alertHelpers(() => fixture);
export const PASSWORD = 'Test-only-password-2026';
export async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
export const send = (path: string, body?: unknown, method = 'POST') =>
  fixture.request(path, { method, ...(body === undefined ? {} : { body }) });
export const create = (events: string[] = ['alert.opened'], extra = {}) =>
  data(
    send('/account/webhooks', {
      name: 'Ops channel',
      url: 'https://hooks.example.com/factorymind',
      events,
      password: PASSWORD,
      ...extra,
    })
  );
export const deliveries = async (id: string, query = '') =>
  (await data(fixture.request(`/account/webhooks/${id}/deliveries${query}`)))
    .items;
/** Open an alert on a fresh asset. */
export async function openAlert() {
  const machine = await asset();
  await rule(machine.id);
  expect((await ingest(machine.id, [[0, { temperature: 95 }]])).status).toBe(
    201
  );
  return machine;
}
export const verify = (secret: string, request: WebhookRequest) => {
  const [t, v1] = request.headers['X-FactoryMind-Signature']
    .split(',')
    .map((part) => part.split('=')[1]);
  return (
    createHmac('sha256', secret)
      .update(`${t}.${request.body}`)
      .digest('hex') === v1
  );
};
