import { afterEach, beforeEach, expect, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { configureWebhookDispatch } from './operations';
import type { WebhookRequest } from './webhook-transport';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
export let sent: WebhookRequest[];
let restore: () => void;
/** A fresh backend per test; webhook deliveries are captured in `sent`, not delivered. */
export function setupWorkAssignmentFixture() {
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

export const PASSWORD = 'Test-only-password-2026';
type Order = { id: string; version: number };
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
const as =
  (cookie: string) =>
  (
    path: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST'
  ) =>
    fixture.request(path, {
      method,
      cookie,
      ...(body === undefined ? {} : { body }),
    });
export const alice = () => as(fixture.alice.cookie);
export const bob = () => as(fixture.bob.cookie);
const withToken =
  (secret: string) =>
  (
    path: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST'
  ) =>
    fixture.request(path, {
      cookie: '',
      origin: '',
      method,
      ...(body === undefined ? {} : { body }),
      headers: { Authorization: 'Bearer ' + secret },
    });
export async function token(scopes: string[]) {
  const minted = await data(
    alice()('/auth/tokens', {
      name: scopes.join(' '),
      password: PASSWORD,
      scopes,
      expiresInDays: 1,
    })
  );
  return withToken(minted.secret as string);
}
/** Alice invites Bob with `role`; Bob joins and switches to her workspace. */
export async function join(role: string) {
  const invite = await data(
    alice()('/account/team/invitations', { role, expiresInDays: 3 })
  );
  await data(bob()('/account/memberships/accept', { code: invite.code }));
  await data(
    bob()('/account/memberships/active', { workspaceId: fixture.alice.id })
  );
}
export const craft = (name: string) => data(alice()('/crafts', { name }));
export const technician = (body: Record<string, unknown>) =>
  data(alice()('/technicians', body));
export const create = (body: Record<string, unknown>) =>
  alice()('/work-orders', body);
export const order = (body: Record<string, unknown>) => data(create(body));
export const patch = (target: Order, body: Record<string, unknown>) =>
  alice()(
    '/work-orders/' + target.id,
    { version: target.version, ...body },
    'PATCH'
  );
export const events = () =>
  fixture.db
    .prepare(
      "SELECT event, resource_id, metadata_json, actor_id FROM audit_events WHERE user_id = ? AND event LIKE 'work_order.%' ORDER BY seq"
    )
    .all(fixture.alice.id)
    .map((row) => ({
      event: String(row.event),
      resourceId: String(row.resource_id),
      metadata: JSON.parse(String(row.metadata_json)),
      actorId: row.actor_id,
    }));
/** A workspace with two crafts, Ana (mechanical) and Volt Ltd (electrical). */
export async function crew() {
  await craft('Mechanical');
  await craft('Electrical');
  const ana = await technician({
    name: 'Ana Ruiz',
    crafts: ['Mechanical'],
    weeklyHours: 38,
  });
  const volt = await technician({ name: 'Volt Ltd', crafts: ['Electrical'] });
  return { ana, volt };
}
