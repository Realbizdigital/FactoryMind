import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { transaction } from './database';
import { configureWebhookDispatch } from './operations';
import type { WebhookRequest } from './webhook-transport';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
export let sent: WebhookRequest[];
let restore: () => void;
/** A fresh backend per test; webhook deliveries are captured in `sent`, not delivered. */
export function setupWorkRequestFixture() {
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
type Request = { id: string; number: string; version: number };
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
  return error as { code: string; message: string; existingId?: string };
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
export const withToken =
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
  return { id: minted.token.id as string, secret: minted.secret as string };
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
export const machine = (name = 'Conveyor 3', cookie = fixture.alice.cookie) =>
  data(as(cookie)('/assets', { name, equipmentType: 'Conveyor' }));
export const report = (
  body: Record<string, unknown>,
  cookie = fixture.alice.cookie
) => as(cookie)('/work-requests', body);
export const accept = (request: Request, body: Record<string, unknown> = {}) =>
  alice()(`/work-requests/${request.id}/accept`, {
    version: request.version,
    ...body,
  });
export const decline = (request: Request, reason: unknown = 'Not a fault') =>
  alice()(`/work-requests/${request.id}/decline`, {
    version: request.version,
    reason,
  });
export const events = async () =>
  (await data(alice()('/audit?limit=100'))).items as {
    event: string;
    resourceId: string;
    metadata: Record<string, unknown>;
    actorId: string | null;
  }[];
/** Insert requests straight into the table, numbered from `from`. */
export function insertRequests(count: number, from: number, status: string) {
  const stamp = new Date(fixture.now()).toISOString();
  transaction(fixture.db, () => {
    const insert = fixture.db.prepare(
      "INSERT INTO work_requests (id, user_id, number, asset_id, title, title_key, description, location, urgency, status, requested_by, requested_via, work_order_id, decision_note, decided_by, decided_at, created_at, updated_at) VALUES (?, ?, ?, NULL, 'Filler', ?, '', '', 'normal', ?, NULL, 'session', NULL, ?, NULL, ?, ?, ?)"
    );
    for (let index = 0; index < count; index += 1)
      insert.run(
        randomUUID(),
        fixture.alice.id,
        from + index,
        'filler ' + (from + index),
        status,
        status === 'declined' ? 'Filler' : '',
        status === 'open' ? null : stamp,
        stamp,
        stamp
      );
  });
}
