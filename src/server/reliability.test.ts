// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import type { WorkOrder } from './operations';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  // Scenarios span longer than the fixture's eight-hour sessions.
  fixture.db
    .prepare('UPDATE sessions SET expires_ms = ?')
    .run(fixture.now() + 30 * 86400000);
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
const HOUR = 3600000;
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
const post = (path: string, body: unknown, cookie?: string) =>
  data(fixture.request(path, { method: 'POST', body, cookie }));
const asset = (name: string, cookie?: string) =>
  post('/assets', { name, equipmentType: 'Pump' }, cookie);
const order = (body: Record<string, unknown>) =>
  post('/work-orders', { title: 'Work', ...body });
async function move(
  value: { id: string; version: number },
  ...statuses: string[]
): Promise<WorkOrder> {
  let current = value as WorkOrder;
  for (const status of statuses)
    current = await data(
      fixture.request('/work-orders/' + value.id, {
        method: 'PATCH',
        body: { status, version: current.version },
      })
    );
  return current;
}
const at = (hours: number, start: number) =>
  new Date(start + hours * HOUR).toISOString();

describe('work-order lifecycle times and classification', () => {
  it('records start and completion times and clears them on reopen', async () => {
    const created = await order({ maintenanceType: 'corrective' });
    expect(created).toMatchObject({
      maintenanceType: 'corrective',
      startedAt: null,
      completedAt: null,
    });
    fixture.advance(HOUR);
    const started = await move(created, 'in_progress');
    expect(started.startedAt).toBe(new Date(fixture.now()).toISOString());
    fixture.advance(HOUR);
    const completed = await move(started, 'completed');
    expect(completed).toMatchObject({
      startedAt: started.startedAt,
      completedAt: new Date(fixture.now()).toISOString(),
    });
    const edited = await data(
      fixture.request('/work-orders/' + created.id, {
        method: 'PATCH',
        body: { title: 'Renamed', version: completed.version },
      })
    );
    expect(edited.completedAt).toBe(completed.completedAt);
    const reopened = await move(edited, 'open');
    expect(reopened).toMatchObject({ startedAt: null, completedAt: null });
    const cancelled = await move(reopened, 'in_progress', 'cancelled');
    expect(cancelled.startedAt).toEqual(expect.any(String));
    expect(cancelled.completedAt).toBeNull();
  });

  it('classifies, reclassifies and filters by maintenance type', async () => {
    const unclassified = await order({});
    expect(unclassified.maintenanceType).toBeNull();
    await order({ maintenanceType: 'preventive' });
    await order({ maintenanceType: 'inspection' });
    const changed = await data(
      fixture.request('/work-orders/' + unclassified.id, {
        method: 'PATCH',
        body: { maintenanceType: 'inspection', version: 1 },
      })
    );
    expect(changed.maintenanceType).toBe('inspection');
    const inspections = await data(
      fixture.request('/work-orders?maintenanceType=inspection')
    );
    expect(inspections.total).toBe(2);
    expect(
      (await fixture.request('/work-orders?maintenanceType=urgent')).status
    ).toBe(400);
    expect(
      (
        await fixture.request('/work-orders', {
          method: 'POST',
          body: { title: 'Bad', maintenanceType: 'urgent' },
        })
      ).status
    ).toBe(400);
  });

  it('classifies alert-opened work orders as corrective', async () => {
    const value = await asset('Compressor');
    await post('/alert-rules', {
      assetId: value.id,
      name: 'Hot',
      metric: 'temperature',
      operator: 'gt',
      threshold: 1,
      createWorkOrder: true,
    });
    await post('/assets/' + value.id + '/telemetry', {
      samples: [
        {
          recordedAt: new Date(fixture.now()).toISOString(),
          readings: { temperature: 5 },
        },
      ],
    });
    const orders = await data(fixture.request('/work-orders'));
    expect(orders.items[0].maintenanceType).toBe('corrective');
  });
});

describe('reliability report', () => {
  async function scenario() {
    const start = fixture.now();
    const pump = await asset('Pump A');
    const spare = await asset('Pump B');
    const retired = await asset('Pump C');
    await data(
      fixture.request('/assets/' + retired.id, {
        method: 'PATCH',
        body: { status: 'retired', version: 1 },
      })
    );
    const first = await order({
      assetId: pump.id,
      maintenanceType: 'corrective',
    });
    fixture.advance(2 * HOUR);
    const firstStarted = await move(first, 'in_progress');
    fixture.advance(3 * HOUR);
    await move(firstStarted, 'completed');
    const second = await order({
      assetId: pump.id,
      maintenanceType: 'corrective',
    });
    fixture.advance(HOUR);
    const secondStarted = await move(second, 'in_progress');
    fixture.advance(HOUR);
    await move(secondStarted, 'completed');
    const onTime = await order({
      maintenanceType: 'preventive',
      dueAt: at(10, start),
    });
    const onTimeStarted = await move(onTime, 'in_progress');
    fixture.advance(HOUR);
    await move(onTimeStarted, 'completed');
    const late = await order({
      maintenanceType: 'preventive',
      dueAt: at(8.5, start),
    });
    const lateStarted = await move(late, 'in_progress');
    fixture.advance(HOUR);
    await move(lateStarted, 'completed');
    await move(
      await order({ maintenanceType: 'preventive' }),
      'in_progress',
      'completed'
    );
    await move(await order({}), 'in_progress', 'completed');
    await order({ assetId: pump.id, maintenanceType: 'corrective' });
    fixture.advance(HOUR);
    return { start, pump, spare };
  }

  it('derives MTTR, MTBF, availability, compliance, response and backlog', async () => {
    const { pump } = await scenario();
    const report = await data(fixture.request('/reliability'));
    expect(report).toMatchObject({
      until: new Date(fixture.now()).toISOString(),
      since: new Date(fixture.now() - 90 * 86400000).toISOString(),
      assetId: null,
      corrective: {
        failures: 3,
        repairsCompleted: 2,
        mttrHours: 2,
        medianRepairHours: 2,
        mtbfHours: 6.67,
        availabilityPercent: 76.92,
      },
      preventive: {
        completed: 3,
        completedWithDeadline: 2,
        onTime: 1,
        compliancePercent: 50,
      },
      plannedWorkPercent: 60,
      meanResponseHours: 0.5,
      backlog: { active: 1, averageAgeHours: 1, oldestAgeHours: 1 },
      unclassifiedCompleted: 1,
    });
    expect(report.assets).toEqual([
      {
        assetId: pump.id,
        name: 'Pump A',
        observedHours: 10,
        failures: 3,
        mtbfHours: 3.33,
        mttrHours: 2,
        availabilityPercent: 62.5,
      },
    ]);
  });

  it('narrows to one asset and to an explicit window', async () => {
    const { pump, start } = await scenario();
    const single = await data(
      fixture.request('/reliability?assetId=' + pump.id)
    );
    expect(single).toMatchObject({
      assetId: pump.id,
      corrective: { failures: 3, mtbfHours: 3.33, availabilityPercent: 62.5 },
      preventive: { completed: 0, compliancePercent: null },
      plannedWorkPercent: 0,
      meanResponseHours: 1.5,
      backlog: { active: 1 },
    });
    const early = await data(
      fixture.request(
        '/reliability?since=' +
          encodeURIComponent(at(0, start)) +
          '&until=' +
          encodeURIComponent(at(5, start))
      )
    );
    // Only the first repair finished and only the first two failures were opened by hour 5.
    expect(early.corrective).toMatchObject({
      failures: 2,
      repairsCompleted: 1,
      mttrHours: 3,
      mtbfHours: 5,
    });
    expect(early.preventive.completed).toBe(0);
  });

  it('returns empty indicators for a quiet account and validates input', async () => {
    const report = await data(fixture.request('/reliability'));
    expect(report).toMatchObject({
      corrective: {
        failures: 0,
        repairsCompleted: 0,
        mttrHours: null,
        medianRepairHours: null,
        mtbfHours: null,
        availabilityPercent: null,
      },
      preventive: { completed: 0, compliancePercent: null },
      plannedWorkPercent: null,
      meanResponseHours: null,
      backlog: { active: 0, averageAgeHours: null, oldestAgeHours: null },
      unclassifiedCompleted: 0,
      assets: [],
    });
    const now = fixture.now();
    for (const query of [
      `since=${encodeURIComponent(at(1, now - 10 * HOUR))}&until=${encodeURIComponent(at(0, now - 10 * HOUR))}`,
      `since=${encodeURIComponent(at(0, now - 367 * 24 * HOUR))}`,
      `until=${encodeURIComponent(at(1, now))}`,
    ]) {
      const response = await fixture.request('/reliability?' + query);
      expect(response.status, query).toBe(400);
      expect((await response.json()).error.code).toBe('INVALID_DATE_RANGE');
    }
    expect((await fixture.request('/reliability?extra=1')).status).toBe(400);
    const foreign = await asset('Foreign', fixture.bob.cookie);
    expect(
      (await fixture.request('/reliability?assetId=' + foreign.id)).status
    ).toBe(404);
  });

  it('reports a median between two middle repairs', async () => {
    const value = await asset('Fan');
    for (const hours of [1, 2, 4, 5]) {
      const created = await order({
        assetId: value.id,
        maintenanceType: 'corrective',
      });
      const started = await move(created, 'in_progress');
      fixture.advance(hours * HOUR);
      await move(started, 'completed');
    }
    const report = await data(fixture.request('/reliability'));
    expect(report.corrective).toMatchObject({
      repairsCompleted: 4,
      mttrHours: 3,
      medianRepairHours: 3,
    });
  });
});

describe('failure counting', () => {
  it('ignores cancelled corrective orders and unlinked repairs', async () => {
    const pump = await asset('Pump');
    const falseAlarm = await order({
      assetId: pump.id,
      maintenanceType: 'corrective',
    });
    await move(falseAlarm, 'cancelled');
    const general = await order({ maintenanceType: 'corrective' });
    const started = await move(general, 'in_progress');
    fixture.advance(5 * HOUR);
    await move(started, 'completed');
    const repaired = await order({
      assetId: pump.id,
      maintenanceType: 'corrective',
    });
    const repairing = await move(repaired, 'in_progress');
    fixture.advance(HOUR);
    await move(repairing, 'completed');
    const report = await data(fixture.request('/reliability'));
    expect(report.corrective).toMatchObject({
      failures: 1,
      repairsCompleted: 1,
      mttrHours: 1,
    });
    expect(report.assets).toEqual([
      expect.objectContaining({ assetId: pump.id, failures: 1, mttrHours: 1 }),
    ]);
  });
});
