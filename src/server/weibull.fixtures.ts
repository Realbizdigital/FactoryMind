import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import type { WeibullReport, WorkOrder } from './operations';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
export const HOUR = 3600000;
/** A fresh backend per test, with sessions that outlast multi-year life histories. */
export function setupWeibullFixture() {
  beforeEach(async () => {
    fixture = await backendFixture();
    // Life histories span far longer than the fixture's eight-hour sessions.
    fixture.db
      .prepare('UPDATE sessions SET expires_ms = ?')
      .run(fixture.now() + 5 * 365 * 86400000);
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => {
    fixture.db.close();
    vi.restoreAllMocks();
  });
}
export async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
export const post = (path: string, body: unknown, cookie?: string) =>
  data(fixture.request(path, { method: 'POST', body, cookie }));
export const asset = (name: string, equipmentType = 'Pump', cookie?: string) =>
  post('/assets', { name, equipmentType }, cookie);
export const weibull = (
  query: string,
  cookie?: string
): Promise<WeibullReport> =>
  data(fixture.request('/reliability/weibull?' + query, { cookie }));
export async function move(
  value: WorkOrder,
  status: string,
  afterHours: number
) {
  fixture.advance(afterHours * HOUR);
  return (await data(
    fixture.request('/work-orders/' + value.id, {
      method: 'PATCH',
      body: { status, version: value.version },
    })
  )) as WorkOrder;
}
/** Report an order now, start it and complete it after the given hours. */
export async function work(
  assetId: string,
  body: Record<string, unknown>,
  startAfter: number,
  completeAfter: number
) {
  const order = await post('/work-orders', { title: 'Work', assetId, ...body });
  return move(
    await move(order, 'in_progress', startAfter),
    'completed',
    completeAfter
  );
}
export const iso = (time: number) => new Date(time).toISOString();
/** Store a completed order directly, for histories longer than the API makes practical. */
export function storeOrder(
  assetId: string,
  maintenanceType: string | null,
  problemCode: string | null,
  reported: number,
  completed = reported
) {
  fixture.db
    .prepare(
      "INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, maintenance_type, problem_code, started_at, completed_at, version, created_at, updated_at) VALUES (?, ?, ?, 'Seeded', '', 'medium', 'completed', ?, ?, ?, ?, 1, ?, ?)"
    )
    .run(
      randomUUID(),
      fixture.alice.id,
      assetId,
      maintenanceType,
      problemCode,
      iso(reported),
      iso(completed),
      iso(reported),
      iso(completed)
    );
}
/** An asset registered at `start` that fails after each of `lives` hours, repaired at once. */
export async function history(name: string, start: number, lives: number[]) {
  const created = await asset(name);
  fixture.db
    .prepare('UPDATE assets SET created_at = ? WHERE id = ?')
    .run(iso(start), created.id);
  let renewed = start;
  for (const life of lives) {
    renewed += Math.round(life * HOUR);
    storeOrder(created.id, 'corrective', null, renewed);
  }
  return { id: created.id as string, end: renewed };
}
export const quantiles = (beta: number, eta: number, count: number) =>
  Array.from(
    { length: count },
    (_, index) =>
      eta * (-Math.log(1 - (index + 0.7) / (count + 0.4))) ** (1 / beta)
  );
export const lives = (failures: number[], suspensions: number[]) => [
  ...failures.map((time) => ({ time, failed: true })),
  ...suspensions.map((time) => ({ time, failed: false })),
];
