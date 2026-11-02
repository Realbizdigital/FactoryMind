// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { transaction } from './database';
import { nextOccurrence } from './operations/schedules';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  fixture.db
    .prepare('UPDATE sessions SET expires_ms = ?')
    .run(fixture.now() + 365 * 86400000);
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
const DAY = 86400000;
const day = (offset: number) =>
  new Date(fixture.now() + offset * DAY).toISOString();
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return value.status === 204 ? null : (await value.json()).data;
}
const create = (body: Record<string, unknown>, cookie?: string) =>
  data(
    fixture.request('/maintenance-schedules', {
      method: 'POST',
      cookie,
      body: {
        title: 'Lubricate bearings',
        intervalDays: 30,
        firstDueAt: day(10),
        ...body,
      },
    })
  );
const run = (cookie?: string) =>
  data(
    fixture.request('/maintenance-schedules/run', { method: 'POST', cookie })
  );
const asset = async (cookie?: string) =>
  data(
    fixture.request('/assets', {
      method: 'POST',
      cookie,
      body: { name: 'Conveyor', equipmentType: 'Conveyor' },
    })
  );

describe('occurrence arithmetic', () => {
  it('keeps future occurrences and steps past ones forward by whole intervals', () => {
    expect(nextOccurrence(10 * DAY, 30, 5 * DAY)).toBe(10 * DAY);
    expect(nextOccurrence(10 * DAY, 30, 10 * DAY)).toBe(10 * DAY);
    expect(nextOccurrence(-70 * DAY, 30, 0)).toBe(20 * DAY);
    expect(nextOccurrence(-60 * DAY, 30, 0)).toBe(0);
  });
});

describe('schedule records', () => {
  it('creates with defaults, lists in due order and filters', async () => {
    const motor = await asset();
    const first = await create({ assetId: motor.id });
    expect(first).toMatchObject({
      assetId: motor.id,
      description: '',
      priority: 'medium',
      maintenanceType: 'preventive',
      intervalDays: 30,
      leadDays: 0,
      nextDueAt: day(10),
      active: true,
      lastGeneratedAt: null,
      checklist: [],
      version: 1,
    });
    const sooner = await create({
      firstDueAt: day(2),
      maintenanceType: 'inspection',
    });
    const paused = await create({ firstDueAt: day(1), active: false });
    const listed = await data(fixture.request('/maintenance-schedules'));
    expect(listed.items.map((item: { id: string }) => item.id)).toEqual([
      sooner.id,
      first.id,
      paused.id,
    ]);
    expect(
      (await data(fixture.request('/maintenance-schedules?active=false'))).total
    ).toBe(1);
    expect(
      (
        await data(
          fixture.request('/maintenance-schedules?assetId=' + motor.id)
        )
      ).items[0].id
    ).toBe(first.id);
  });

  it('validates intervals, lead times and ownership', async () => {
    const foreign = await asset(fixture.bob.cookie);
    for (const body of [
      { intervalDays: 0 },
      { intervalDays: 3651 },
      { leadDays: 30 },
      { firstDueAt: 'tomorrow' },
      { maintenanceType: 'corrective' },
      { title: '' },
      { unexpected: true },
    ])
      expect(
        (
          await fixture.request('/maintenance-schedules', {
            method: 'POST',
            body: { title: 'x', intervalDays: 30, firstDueAt: day(1), ...body },
          })
        ).status,
        JSON.stringify(body)
      ).toBe(400);
    expect(
      (
        await fixture.request('/maintenance-schedules', {
          method: 'POST',
          body: {
            title: 'x',
            intervalDays: 30,
            firstDueAt: day(1),
            assetId: foreign.id,
          },
        })
      ).status
    ).toBe(404);
    const owned = await create({});
    expect(
      (
        await fixture.request('/maintenance-schedules/' + owned.id, {
          cookie: fixture.bob.cookie,
        })
      ).status
    ).toBe(404);
  });

  it('edits with merged validation and optimistic versions', async () => {
    const value = await create({ leadDays: 5 });
    const edited = await data(
      fixture.request('/maintenance-schedules/' + value.id, {
        method: 'PATCH',
        body: { intervalDays: 14, priority: 'high', version: 1 },
      })
    );
    expect(edited).toMatchObject({
      intervalDays: 14,
      leadDays: 5,
      priority: 'high',
      title: 'Lubricate bearings',
      version: 2,
    });
    const invalid = await fixture.request(
      '/maintenance-schedules/' + value.id,
      {
        method: 'PATCH',
        body: { intervalDays: 5, version: 2 },
      }
    );
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error.code).toBe('INVALID_SCHEDULE');
    expect(
      (
        await fixture.request('/maintenance-schedules/' + value.id, {
          method: 'PATCH',
          body: { title: 'Stale', version: 1 },
        })
      ).status
    ).toBe(409);
    expect(
      (
        await fixture.request('/maintenance-schedules/' + value.id, {
          method: 'PATCH',
          body: { version: 2 },
        })
      ).status
    ).toBe(400);
  });

  it('enforces the account schedule limit', async () => {
    const stamp = new Date(fixture.now()).toISOString();
    transaction(fixture.db, () => {
      for (let index = 0; index < 500; index += 1)
        fixture.db
          .prepare(
            "INSERT INTO maintenance_schedules (id, user_id, asset_id, title, description, priority, maintenance_type, interval_days, lead_days, next_due_at, active, last_generated_at, version, created_at, updated_at) VALUES (?, ?, NULL, 't', '', 'low', 'preventive', 30, 0, ?, 1, NULL, 1, ?, ?)"
          )
          .run(randomUUID(), fixture.alice.id, stamp, stamp, stamp);
    });
    const response = await fixture.request('/maintenance-schedules', {
      method: 'POST',
      body: { title: 'x', intervalDays: 30, firstDueAt: day(1) },
    });
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe('STORAGE_LIMIT');
  });
});

describe('generating due work', () => {
  it('waits for the lead window, then generates once and advances', async () => {
    const motor = await asset();
    const value = await create({
      assetId: motor.id,
      leadDays: 3,
      priority: 'high',
      description: 'Use grade 2 grease.',
    });
    expect(await run()).toEqual({
      generated: [],
      skippedOccurrences: 0,
      skippedRetiredAssets: 0,
      limited: false,
    });
    fixture.advance(7 * DAY);
    const result = await run();
    expect(result.generated).toEqual([
      {
        scheduleId: value.id,
        workOrderId: expect.any(String),
        dueAt: day(3),
      },
    ]);
    const order = await data(
      fixture.request('/work-orders/' + result.generated[0].workOrderId)
    );
    expect(order).toMatchObject({
      assetId: motor.id,
      title: 'Lubricate bearings',
      description: 'Use grade 2 grease.',
      priority: 'high',
      maintenanceType: 'preventive',
      scheduleId: value.id,
      dueAt: day(3),
      status: 'open',
    });
    const advanced = await data(
      fixture.request('/maintenance-schedules/' + value.id)
    );
    expect(advanced).toMatchObject({
      nextDueAt: day(33),
      lastGeneratedAt: day(0),
      version: 2,
    });
    expect((await run()).generated).toEqual([]);
    const audit = await data(fixture.request('/audit'));
    expect(
      audit.items.find(
        (item: { event: string }) => item.event === 'maintenance_schedule.run'
      )
    ).toMatchObject({ metadata: { generated: 1 } });
  });

  it('opens one order for missed occurrences and skips the rest', async () => {
    const value = await create({ firstDueAt: day(-100) });
    const result = await run();
    expect(
      result.generated.map((item: { dueAt: string }) => item.dueAt)
    ).toEqual([day(-100)]);
    expect(result.skippedOccurrences).toBe(3);
    expect(
      (await data(fixture.request('/maintenance-schedules/' + value.id)))
        .nextDueAt
    ).toBe(day(20));
  });

  it('also opens the next occurrence when it falls inside the lead time', async () => {
    await create({ intervalDays: 7, leadDays: 5, firstDueAt: day(-3) });
    const result = await run();
    expect(
      result.generated.map((item: { dueAt: string }) => item.dueAt)
    ).toEqual([day(-3), day(4)]);
    expect(result.skippedOccurrences).toBe(0);
  });

  it('generates an occurrence due exactly now', async () => {
    await create({ firstDueAt: day(0) });
    expect((await run()).generated).toHaveLength(1);
  });

  it('skips inactive schedules, retired assets and other accounts', async () => {
    await create({ firstDueAt: day(-1), active: false });
    const retired = await asset();
    await data(
      fixture.request('/assets/' + retired.id, {
        method: 'PATCH',
        body: { status: 'retired', version: 1 },
      })
    );
    const parked = await create({ assetId: retired.id, firstDueAt: day(-1) });
    await create({ firstDueAt: day(-1) }, fixture.bob.cookie);
    const result = await run();
    expect(result).toMatchObject({ generated: [], skippedRetiredAssets: 1 });
    expect(
      (await data(fixture.request('/maintenance-schedules/' + parked.id)))
        .version
    ).toBe(1);
    expect((await run(fixture.bob.cookie)).generated).toHaveLength(1);
  });

  it('never duplicates an occurrence and stops at the work-order limit', async () => {
    const value = await create({ firstDueAt: day(-1) });
    const first = await run();
    const rewound = await data(
      fixture.request('/maintenance-schedules/' + value.id, {
        method: 'PATCH',
        body: { nextDueAt: day(-1), version: 2 },
      })
    );
    expect(rewound.nextDueAt).toBe(day(-1));
    expect((await run()).generated).toEqual([]);
    expect(
      (await data(fixture.request('/work-orders?maintenanceType=preventive')))
        .total
    ).toBe(1);
    expect(first.generated).toHaveLength(1);

    await create({ firstDueAt: day(-1), title: 'Blocked' });
    const stamp = new Date(fixture.now()).toISOString();
    transaction(fixture.db, () => {
      for (let index = 0; index < 4999; index += 1)
        fixture.db
          .prepare(
            "INSERT INTO work_orders (id, user_id, title, description, priority, status, version, created_at, updated_at) VALUES (?, ?, 'Filler', '', 'low', 'open', 1, ?, ?)"
          )
          .run(randomUUID(), fixture.alice.id, stamp, stamp);
    });
    expect(await run()).toMatchObject({ generated: [], limited: true });
  });

  it('keeps generated orders when the schedule is deleted', async () => {
    const value = await create({ firstDueAt: day(-1) });
    const result = await run();
    expect(
      (
        await fixture.request('/maintenance-schedules/' + value.id, {
          method: 'DELETE',
          body: { version: 1 },
        })
      ).status
    ).toBe(409);
    await data(
      fixture.request('/maintenance-schedules/' + value.id, {
        method: 'DELETE',
        body: { version: 2 },
      })
    );
    expect(
      (await fixture.request('/maintenance-schedules/' + value.id)).status
    ).toBe(404);
    const order = await data(
      fixture.request('/work-orders/' + result.generated[0].workOrderId)
    );
    expect(order.scheduleId).toBeNull();
  });

  it('requires work-order scopes for integrations', async () => {
    await create({ firstDueAt: day(-1) });
    const mint = async (scopes: string[]) =>
      (
        await data(
          fixture.request('/auth/tokens', {
            method: 'POST',
            body: {
              name: 'Planner',
              password: 'Test-only-password-2026',
              scopes,
              expiresInDays: 1,
            },
          })
        )
      ).secret;
    const as = (secret: string, path: string, method = 'GET') =>
      fixture.request(path, {
        cookie: '',
        origin: '',
        method,
        headers: { Authorization: 'Bearer ' + secret },
      });
    const reader = await mint(['work-orders:read']);
    expect((await as(reader, '/maintenance-schedules')).status).toBe(200);
    expect(
      (await as(reader, '/maintenance-schedules/run', 'POST')).status
    ).toBe(403);
    const writer = await mint(['work-orders:write']);
    const response = await as(writer, '/maintenance-schedules/run', 'POST');
    expect(response.status).toBe(200);
    expect((await response.json()).data.generated).toHaveLength(1);
  });
});

describe('planned work on generated orders', () => {
  const craft = (name: string, cookie?: string) =>
    data(
      fixture.request('/crafts', { method: 'POST', cookie, body: { name } })
    );
  const patch = (id: string, body: Record<string, unknown>) =>
    fixture.request('/maintenance-schedules/' + id, { method: 'PATCH', body });

  it('gives each generated order the schedule craft and estimate', async () => {
    const mechanical = await craft('Mechanical');
    const value = await create({
      firstDueAt: day(0),
      craft: 'mechanical',
      estimatedHours: 2.5,
    });
    expect(value).toMatchObject({ craft: 'Mechanical', estimatedHours: 2.5 });
    const [generated] = (await run()).generated;
    expect(
      await data(fixture.request('/work-orders/' + generated.workOrderId))
    ).toMatchObject({
      craft: 'Mechanical',
      estimatedHours: 2.5,
      assigneeId: null,
    });
    // Renames follow, and a retired craft stays on the schedule that names it.
    await data(
      fixture.request('/crafts/' + mechanical.id, {
        method: 'PATCH',
        body: { name: 'Fitter', active: false, version: 1 },
      })
    );
    const kept = await data(patch(value.id, { title: 'Grease', version: 2 }));
    expect(kept).toMatchObject({ craft: 'Fitter', estimatedHours: 2.5 });
    fixture.advance(30 * DAY);
    const [next] = (await run()).generated;
    expect(
      await data(fixture.request('/work-orders/' + next.workOrderId))
    ).toMatchObject({ craft: 'Fitter', estimatedHours: 2.5 });
    const cleared = await data(
      patch(value.id, { craft: null, estimatedHours: null, version: 4 })
    );
    expect(cleared).toMatchObject({ craft: null, estimatedHours: null });
    // Once cleared, the retired craft cannot come back.
    const refused = await patch(value.id, { craft: 'Fitter', version: 5 });
    expect(refused.status).toBe(400);
    expect((await refused.json()).error.code).toBe('UNKNOWN_CRAFT');
  });

  it('accepts only active crafts of the workspace and bounded estimates', async () => {
    await craft('Electrical', fixture.bob.cookie);
    for (const [body, code] of [
      [{ craft: 'Electrical' }, 'UNKNOWN_CRAFT'],
      [{ estimatedHours: 0 }, 'VALIDATION_ERROR'],
      [{ estimatedHours: 10001 }, 'VALIDATION_ERROR'],
      [{ craft: '' }, 'VALIDATION_ERROR'],
    ] as const) {
      const response = await fixture.request('/maintenance-schedules', {
        method: 'POST',
        body: {
          title: 'Check',
          intervalDays: 7,
          firstDueAt: day(1),
          ...body,
        },
      });
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect((await response.json()).error.code).toBe(code);
    }
    const listed = await data(fixture.request('/maintenance-schedules'));
    expect(listed.total).toBe(0);
  });
});
