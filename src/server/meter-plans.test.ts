// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
const send = (path: string, body?: unknown, method = 'POST') =>
  fixture.request(path, { method, ...(body === undefined ? {} : { body }) });
let tick = 0;
/** Store one sample per reading set, each a second after the previous one. */
async function readings(assetId: string, ...values: Record<string, number>[]) {
  for (const value of values) {
    tick += 1000;
    await data(
      send('/assets/' + assetId + '/telemetry', {
        samples: [
          {
            recordedAt: new Date(fixture.now() - 600000 + tick).toISOString(),
            readings: value,
          },
        ],
      })
    );
  }
}
const base = (assetId: string) => ({
  assetId,
  title: 'Service',
  metric: 'strokes',
  interval: 100,
});
const generated = async (planId: string) =>
  (await data(fixture.request('/work-orders?limit=100'))).items.filter(
    (order: { meterPlanId: string | null }) => order.meterPlanId === planId
  );
beforeEach(() => {
  tick = 0;
});

describe('usage-based maintenance plans', () => {
  it('opens a work order when the counter reaches the next service point', async () => {
    const compressor = await data(
      send('/assets', { name: 'Compressor', equipmentType: 'Compressor' })
    );
    await readings(compressor.id, { run_hours: 120 });
    const created = await data(
      send('/meter-plans', {
        assetId: compressor.id,
        title: 'Change oil',
        metric: 'run_hours',
        interval: 500,
        lead: 20,
        checklist: [{ description: 'Drain oil' }],
      })
    );
    // Defaults to the latest reading plus one interval.
    expect(created).toMatchObject({
      nextDue: 620,
      lastValue: 120,
      usedPercent: 0,
      active: true,
      version: 1,
    });
    await readings(compressor.id, { run_hours: 590 }, { temperature: 70 });
    expect(await generated(created.id)).toEqual([]);
    // Inside the lead window (620 - 20).
    await readings(compressor.id, { run_hours: 601 });
    const [order] = await generated(created.id);
    expect(order).toMatchObject({
      title: 'Change oil',
      assetId: compressor.id,
      maintenanceType: 'preventive',
      meterDue: 620,
      checklist: { total: 1, requiredOpen: 1 },
    });
    expect(order.description).toContain('Due at run_hours 620; reading 601');
    const after = await data(fixture.request('/meter-plans/' + created.id));
    expect(after).toMatchObject({ nextDue: 1120, lastValue: 601 });
    // The next interval starts at 620, after the current reading, so none of it is used.
    expect(after.usedPercent).toBe(0);
    expect(after.lastGeneratedAt).not.toBeNull();
    // Another reading in the same interval opens nothing new.
    await readings(compressor.id, { run_hours: 640 });
    expect(await generated(created.id)).toHaveLength(1);
  });

  it('skips missed service points, ignores late readings and survives counter resets', async () => {
    const press = await data(
      send('/assets', { name: 'Press', equipmentType: 'Press' })
    );
    const created = await data(
      send('/meter-plans', {
        assetId: press.id,
        title: 'Inspect clutch',
        maintenanceType: 'inspection',
        metric: 'strokes',
        interval: 1000,
        nextDue: 1000,
      })
    );
    // A jump past several service points opens one order and skips the rest.
    await readings(press.id, { strokes: 3500 });
    let orders = await generated(created.id);
    expect(orders.map((order: { meterDue: number }) => order.meterDue)).toEqual(
      [1000]
    );
    expect(
      (await data(fixture.request('/meter-plans/' + created.id))).nextDue
    ).toBe(4000);
    // An older sample arriving late never moves the counter back.
    await data(
      send('/assets/' + press.id + '/telemetry', {
        samples: [
          {
            recordedAt: new Date(fixture.now() - 3600000).toISOString(),
            readings: { strokes: 10 },
          },
        ],
      })
    );
    expect(
      (await data(fixture.request('/meter-plans/' + created.id))).lastValue
    ).toBe(3500);
    // A reset keeps the 500 strokes that were left before the next service.
    await readings(press.id, { strokes: 40 });
    const reset = await data(fixture.request('/meter-plans/' + created.id));
    expect(reset).toMatchObject({ lastValue: 40, nextDue: 540 });
    await readings(press.id, { strokes: 560 });
    orders = await generated(created.id);
    expect(
      orders.map((order: { meterDue: number }) => order.meterDue).sort()
    ).toEqual([1000, 540].sort());
    const events = (await data(fixture.request('/audit?limit=50'))).items.map(
      (item: { event: string }) => item.event
    );
    expect(events).toEqual(
      expect.arrayContaining([
        'meter_plan.points_skipped',
        'meter_plan.counter_reset',
      ])
    );
  });

  it('skips any number of service points in constant time', async () => {
    const counter = await data(
      send('/assets', { name: 'Counter', equipmentType: 'Sensor' })
    );
    const created = await data(
      send('/meter-plans', {
        assetId: counter.id,
        title: 'Calibrate',
        metric: 'pulses',
        interval: 1,
        nextDue: 1,
      })
    );
    const started = performance.now();
    await readings(counter.id, { pulses: 1e12 });
    expect(performance.now() - started).toBeLessThan(2000);
    expect(await generated(created.id)).toHaveLength(1);
    const after = await data(fixture.request('/meter-plans/' + created.id));
    expect(after.nextDue).toBeGreaterThan(1e12);
    expect(after.nextDue).toBeLessThanOrEqual(1e12 + 1);
    expect(
      (await send('/meter-plans', { ...base(counter.id), interval: 0.0005 }))
        .status
    ).toBe(400);
  });

  it('reads only real readings, so built-in property names cannot break ingestion', async () => {
    const pump = await data(
      send('/assets', { name: 'Pump', equipmentType: 'Pump' })
    );
    for (const metric of ['constructor', 'toString', '__proto__'])
      await data(send('/meter-plans', { ...base(pump.id), metric }));
    await data(
      send('/alert-rules', {
        assetId: pump.id,
        name: 'Odd key',
        metric: 'hasOwnProperty',
        operator: 'gt',
        threshold: 1,
        severity: 'warning',
      })
    );
    await readings(pump.id, { temperature: 60 }, { toString: 5 });
    const plans = (
      await data(fixture.request('/meter-plans?assetId=' + pump.id))
    ).items;
    expect(
      plans.find((item: { metric: string }) => item.metric === 'toString')
        .lastValue
    ).toBe(5);
    expect(
      plans.find((item: { metric: string }) => item.metric === 'constructor')
        .lastValue
    ).toBeNull();
  });

  it('opens orders again after a counter reset or a rescheduled service point', async () => {
    const press = await data(
      send('/assets', { name: 'Press', equipmentType: 'Press' })
    );
    const created = await data(
      send('/meter-plans', {
        ...base(press.id),
        interval: 500,
        nextDue: 500,
      })
    );
    // Orders at 500 and 1000, then the meter is replaced and counts the same points again.
    await readings(
      press.id,
      { strokes: 500 },
      { strokes: 1000 },
      { strokes: 0 },
      { strokes: 500 },
      { strokes: 1000 }
    );
    expect(
      (await generated(created.id))
        .map((order: { meterDue: number }) => order.meterDue)
        .sort((a: number, b: number) => a - b)
    ).toEqual([500, 500, 1000, 1000]);
    // A planner moving the next service back to a point that already had an order.
    const current = await data(fixture.request('/meter-plans/' + created.id));
    await data(
      send(
        '/meter-plans/' + created.id,
        { nextDue: 1000, version: current.version },
        'PATCH'
      )
    );
    await readings(press.id, { strokes: 1001 });
    expect(await generated(created.id)).toHaveLength(5);
  });

  it('gives each generated order the plan craft and estimate', async () => {
    const electrical = await data(send('/crafts', { name: 'Electrical' }));
    const pump = await data(
      send('/assets', { name: 'Pump', equipmentType: 'Pump' })
    );
    const created = await data(
      send('/meter-plans', {
        ...base(pump.id),
        craft: 'ELECTRICAL',
        estimatedHours: 0.75,
      })
    );
    expect(created).toMatchObject({
      craft: 'Electrical',
      estimatedHours: 0.75,
    });
    await readings(pump.id, { strokes: 100 });
    const [order] = await generated(created.id);
    expect(order).toMatchObject({ craft: 'Electrical', estimatedHours: 0.75 });
    await data(
      send('/crafts/' + electrical.id, { active: false, version: 1 }, 'PATCH')
    );
    // A retired craft stays on the plan that names it, and on the orders it opens.
    const edited = await data(
      send(
        '/meter-plans/' + created.id,
        { craft: 'Electrical', estimatedHours: 1, version: 1 },
        'PATCH'
      )
    );
    expect(edited).toMatchObject({ craft: 'Electrical', estimatedHours: 1 });
    await readings(pump.id, { strokes: 200 });
    // Both orders open at the same instant, so compare them by meter point.
    expect(
      (await generated(created.id))
        .sort(
          (a: { meterDue: number }, b: { meterDue: number }) =>
            a.meterDue - b.meterDue
        )
        .map((item: { craft: string; estimatedHours: number }) => [
          item.craft,
          item.estimatedHours,
        ])
    ).toEqual([
      ['Electrical', 0.75],
      ['Electrical', 1],
    ]);
    const unknown = await send('/meter-plans', {
      ...base(pump.id),
      craft: 'Hydraulics',
    });
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).error.code).toBe('UNKNOWN_CRAFT');
    const cleared = await data(
      send(
        '/meter-plans/' + created.id,
        { craft: null, estimatedHours: null, version: 2 },
        'PATCH'
      )
    );
    expect(cleared).toMatchObject({ craft: null, estimatedHours: null });
  });

  it('validates, edits, pauses and isolates plans', async () => {
    const mixer = await data(
      send('/assets', { name: 'Mixer', equipmentType: 'Mixer' })
    );
    const base = {
      assetId: mixer.id,
      title: 'Grease',
      metric: 'cycles',
      interval: 100,
    };
    for (const body of [
      { ...base, interval: 0 },
      { ...base, lead: 100 },
      { ...base, metric: '' },
      { ...base, extra: true },
    ])
      expect(
        (await send('/meter-plans', body)).status,
        JSON.stringify(body)
      ).toBe(400);
    expect(
      (
        await fixture.request('/meter-plans', {
          method: 'POST',
          cookie: fixture.bob.cookie,
          body: base,
        })
      ).status
    ).toBe(404);
    const created = await data(send('/meter-plans', base));
    expect(created.nextDue).toBe(100);
    expect(created.usedPercent).toBeNull();
    const paused = await data(
      send(
        '/meter-plans/' + created.id,
        { active: false, interval: 200, version: 1 },
        'PATCH'
      )
    );
    expect(paused).toMatchObject({ active: false, interval: 200, version: 2 });
    await readings(mixer.id, { cycles: 150 });
    expect(await generated(created.id)).toEqual([]);
    expect(
      (
        await send(
          '/meter-plans/' + created.id,
          { lead: 300, version: 2 },
          'PATCH'
        )
      ).status
    ).toBe(400);
    expect(
      (
        await send(
          '/meter-plans/' + created.id,
          { title: 'x', version: 1 },
          'PATCH'
        )
      ).status
    ).toBe(409);
    const listed = await data(
      fixture.request('/meter-plans?active=false&assetId=' + mixer.id)
    );
    expect(listed.total).toBe(1);
    expect(
      (
        await fixture.request('/meter-plans/' + created.id, {
          cookie: fixture.bob.cookie,
        })
      ).status
    ).toBe(404);
    await data(
      send('/assets/' + mixer.id, { status: 'retired', version: 1 }, 'PATCH')
    );
    const retired = await send('/meter-plans', base);
    expect(retired.status).toBe(409);
    expect((await retired.json()).error.code).toBe('ASSET_RETIRED');
  });
});
