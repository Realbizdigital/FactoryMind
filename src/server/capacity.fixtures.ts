import { afterEach, beforeEach, expect, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
/** A fresh backend per test, with request logs silenced. */
export function setupCapacityFixture() {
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
export const order = (body: Record<string, unknown>) =>
  data(send('/work-orders', { title: 'Work', ...body }));
export const capacity = (query = '') =>
  data(send('/planning/capacity' + query));
type Cell = { week: string; plannedHours: number; overloaded: boolean };
export type Row = { craft?: string | null; name?: string; load: Cell[] };
/** A row's [available, planned, orders, overloaded] per week. */
export const cells = (row: { load: Record<string, unknown>[] }) =>
  row.load.map((cell) => [
    cell.availableHours,
    cell.plannedHours,
    cell.orders,
    cell.overloaded,
  ]);

/**
 * Fixture week 2026-W44 (the fixture clock is Wednesday 28 October 2026). Ana holds
 * Mechanical (40 h), Ben holds both crafts (30 h, so 15 h each) and Volt Ltd holds
 * Electrical (20 h): Mechanical has 55 h a week, Electrical 35 h and the crew 90 h.
 */
export async function workshop() {
  for (const name of ['Mechanical', 'Electrical', 'Rigging'])
    await data(send('/crafts', { name }));
  const rigging = (await data(send('/crafts'))).items.find(
    (craft: { name: string }) => craft.name === 'Rigging'
  );
  await data(
    send(
      '/crafts/' + rigging.id,
      { active: false, version: rigging.version },
      'PATCH'
    )
  );
  const technician = (body: Record<string, unknown>) =>
    data(send('/technicians', body));
  return {
    ana: await technician({
      name: 'Ana',
      crafts: ['Mechanical'],
      weeklyHours: 40,
    }),
    ben: await technician({
      name: 'Ben',
      crafts: ['Mechanical', 'Electrical'],
      weeklyHours: 30,
    }),
    volt: await technician({
      name: 'Volt Ltd',
      crafts: ['Electrical'],
      weeklyHours: 20,
    }),
    omar: await technician({
      name: 'Omar',
      crafts: ['Mechanical'],
      weeklyHours: 38,
    }),
  };
}
