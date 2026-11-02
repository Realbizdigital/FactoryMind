import { afterEach, beforeEach, expect, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
/** A fresh backend per test, with request logs silenced. */
export function setupLevellingFixture() {
  beforeEach(async () => {
    fixture = await backendFixture();
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => {
    fixture.db.close();
    vi.restoreAllMocks();
  });
}

export const PASSWORD = 'Test-only-password-2026';
type Order = { id: string; version: number; scheduledWeek: string | null };
export type Change = {
  workOrderId: string;
  fromWeek: string | null;
  toWeek: string | null;
  late: boolean;
};
export async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
export async function refused(
  response: Response | Promise<Response>,
  status: number,
  code: string
) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBe(status);
  expect((await value.json()).error.code).toBe(code);
}
export const send = (
  path: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
  cookie = fixture.alice.cookie
) =>
  fixture.request(path, {
    method,
    cookie,
    ...(body === undefined ? {} : { body }),
  });
/** A second apart, so orders of equal priority and due date level oldest first. */
export function order(
  title: string,
  body: Record<string, unknown>
): Promise<Order> {
  fixture.advance(1000);
  return data(send('/work-orders', { title, ...body }));
}
export const level = (body: Record<string, unknown> = {}, cookie?: string) =>
  send('/planning/schedule/level', body, 'POST', cookie);
export const read = (target: Order): Promise<Order> =>
  data(send('/work-orders/' + target.id));
/** Each change as [title, from, to, late], titles looked up by ID. */
export const moves = (
  result: { changes: Change[] },
  titles: Record<string, string>
) =>
  result.changes.map((change) => [
    titles[change.workOrderId],
    change.fromWeek,
    change.toWeek,
    change.late,
  ]);
export const technician = (body: Record<string, unknown>) =>
  data(send('/technicians', body));
export const titlesOf = (orders: Record<string, Order>) =>
  Object.fromEntries(
    Object.entries(orders).map(([title, value]) => [value.id, title])
  );
