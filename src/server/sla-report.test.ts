// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import {
  configureWebhookDispatch,
  createAsset,
  createOrder,
  getOrder,
  patchOrder,
  patchSlaTarget,
  slaReport,
  type SlaPriority,
} from './operations';
import { assetSchema, orderSchema } from './contracts';

const HOUR = 3600000;
let fixture: Awaited<ReturnType<typeof backendFixture>>;
let restore: () => void;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  restore = configureWebhookDispatch({ automatic: false });
});
afterEach(() => {
  restore();
  fixture.db.close();
  vi.restoreAllMocks();
});

const alice = () => fixture.alice.id;
const at = (stamp: string) => Date.parse(stamp);
function targets(
  priority: SlaPriority,
  responseHours: number,
  resolutionHours: number
) {
  patchSlaTarget(
    fixture.db,
    alice(),
    priority,
    { responseHours, resolutionHours, version: 0 },
    at('2026-09-01T00:00:00.000Z')
  );
}
const asset = (name: string) =>
  createAsset(
    fixture.db,
    alice(),
    assetSchema.parse({ name, equipmentType: 'Pump' }),
    at('2026-09-01T00:00:00.000Z')
  );
/** Open an order at `opened`, then move it through `steps` (hours after opening, status). */
function order(
  input: Record<string, unknown>,
  opened: string,
  steps: [number, string][] = []
) {
  const created = createOrder(
    fixture.db,
    alice(),
    orderSchema.parse({ title: 'Repair', ...input }),
    at(opened)
  );
  for (const [hours, status] of steps)
    patchOrder(
      fixture.db,
      alice(),
      created.id,
      {
        status: status as 'in_progress',
        version: getOrder(fixture.db, alice(), created.id).version,
      },
      { closesPermits: true },
      at(opened) + hours * HOUR
    );
  return created;
}
const empty = {
  met: 0,
  breached: 0,
  running: 0,
  compliancePercent: null,
  medianHours: null,
  p90Hours: null,
};

/**
 * Critical (1 h / 4 h) work on the pump in September, high (2 h / 24 h) work on the fan
 * and on no asset in October, and orders the report leaves out.
 */
function history() {
  targets('critical', 1, 4);
  targets('high', 2, 24);
  const pump = asset('Pump');
  const fan = asset('Fan');
  order(
    { priority: 'critical', assetId: pump.id },
    '2026-09-10T00:00:00.000Z',
    [
      [0.5, 'in_progress'],
      [3, 'completed'],
    ]
  );
  order(
    { priority: 'critical', assetId: pump.id },
    '2026-09-20T00:00:00.000Z',
    [
      [2, 'in_progress'],
      [5, 'completed'],
    ]
  );
  order({ priority: 'high', assetId: fan.id }, '2026-10-05T00:00:00.000Z', [
    [1, 'in_progress'],
    [30, 'completed'],
  ]);
  // Started late and still in progress well past its resolution target.
  order({ priority: 'high' }, '2026-10-20T00:00:00.000Z', [[4, 'in_progress']]);
  // Opened an hour before the report: both clocks still running.
  order({ priority: 'high', assetId: fan.id }, '2026-10-27T12:00:00.000Z');
  // Left out: no targets, planned work, cancelled in time, outside the window.
  order({ priority: 'medium' }, '2026-10-01T00:00:00.000Z');
  order(
    { priority: 'critical', maintenanceType: 'preventive' },
    '2026-10-01T00:00:00.000Z'
  );
  order({ priority: 'high' }, '2026-10-02T00:00:00.000Z', [[1, 'cancelled']]);
  order({ priority: 'high' }, '2026-08-30T00:00:00.000Z');
  return { pump, fan };
}
const report = (filters: Record<string, string> = {}) =>
  slaReport(
    fixture.db,
    alice(),
    { since: '2026-09-01T00:00:00.000Z', ...filters },
    at('2026-10-27T13:00:00.000Z')
  );

describe('SLA compliance', () => {
  it('reports met, breached and running clocks with median and 90th-percentile times', () => {
    history();
    const result = report();
    expect(result).toMatchObject({
      since: '2026-09-01T00:00:00.000Z',
      until: '2026-10-27T13:00:00.000Z',
      assetId: null,
    });
    expect(result.overall).toEqual({
      orders: 5,
      // Times of 0.5, 1, 2 and 4 hours to start; one order has not started.
      response: {
        met: 2,
        breached: 2,
        running: 1,
        compliancePercent: 50,
        medianHours: 1.5,
        p90Hours: 3.4,
      },
      // 3, 5 and 30 hours to complete; the order still in progress past its due
      // time counts as breached without a time.
      resolution: {
        met: 1,
        breached: 3,
        running: 1,
        compliancePercent: 25,
        medianHours: 5,
        p90Hours: 25,
      },
    });
  });

  it('breaks compliance down by priority, month and asset', () => {
    const { pump, fan } = history();
    const result = report();
    const critical = {
      orders: 2,
      response: {
        met: 1,
        breached: 1,
        running: 0,
        compliancePercent: 50,
        medianHours: 1.25,
        p90Hours: 1.85,
      },
      resolution: {
        met: 1,
        breached: 1,
        running: 0,
        compliancePercent: 50,
        medianHours: 4,
        p90Hours: 4.8,
      },
    };
    const high = {
      orders: 3,
      response: {
        met: 1,
        breached: 1,
        running: 1,
        compliancePercent: 50,
        medianHours: 2.5,
        p90Hours: 3.7,
      },
      resolution: {
        met: 0,
        breached: 2,
        running: 1,
        compliancePercent: 0,
        medianHours: 30,
        p90Hours: 30,
      },
    };
    const none = { orders: 0, response: empty, resolution: empty };
    expect(result.byPriority).toEqual([
      { priority: 'critical', ...critical },
      { priority: 'high', ...high },
      { priority: 'medium', ...none },
      { priority: 'low', ...none },
    ]);
    expect(result.byMonth).toEqual([
      { month: '2026-09', ...critical },
      { month: '2026-10', ...high },
    ]);
    // Most breaches first, then most orders.
    expect(
      result.byAsset.map((item) => [
        item.assetId,
        item.name,
        item.orders,
        item.response.breached + item.resolution.breached,
      ])
    ).toEqual([
      [pump.id, 'Pump', 2, 2],
      [null, 'No specific asset', 1, 2],
      [fan.id, 'Fan', 2, 1],
    ]);
    expect(report({ assetId: fan.id }).overall).toMatchObject({
      orders: 2,
      response: { met: 1, running: 1, medianHours: 1 },
      resolution: { breached: 1, running: 1, medianHours: 30 },
    });
  });

  it('lists every month of the window, empty ones included', () => {
    expect(
      report({
        since: '2026-07-15T00:00:00.000Z',
        until: '2026-10-01T00:00:00.000Z',
      }).byMonth.map((item) => [item.month, item.orders])
    ).toEqual([
      ['2026-07', 0],
      ['2026-08', 0],
      ['2026-09', 0],
      ['2026-10', 0],
    ]);
  });
});

describe('SLA compliance API', () => {
  async function data(response: Response | Promise<Response>) {
    const value = await response;
    expect(value.status, await value.clone().text()).toBeLessThan(300);
    return (await value.json()).data;
  }
  async function refused(
    response: Response | Promise<Response>,
    status: number,
    errorCode?: string
  ) {
    const value = await response;
    expect(value.status, await value.clone().text()).toBe(status);
    if (errorCode) expect((await value.json()).error.code).toBe(errorCode);
  }
  const get = (path: string, cookie = fixture.alice.cookie) =>
    fixture.request(path, { cookie });

  it('reports the last 90 days by default, recording breaches first', async () => {
    patchSlaTarget(
      fixture.db,
      alice(),
      'high',
      { responseHours: 1, resolutionHours: 8, version: 0 },
      fixture.now()
    );
    await data(
      fixture.request('/work-orders', {
        method: 'POST',
        body: { title: 'Belt slipping', priority: 'high' },
      })
    );
    fixture.advance(2 * HOUR);
    const result = await data(get('/reports/sla'));
    expect(Date.parse(result.until) - Date.parse(result.since)).toBe(
      90 * 24 * HOUR
    );
    expect(result.byPriority[1]).toMatchObject({
      priority: 'high',
      orders: 1,
      response: { breached: 1, compliancePercent: 0 },
      resolution: { running: 1 },
    });
    expect(
      fixture.db
        .prepare(
          "SELECT count(*) AS total FROM audit_events WHERE event = 'work_order.sla_breached'"
        )
        .get()!.total
    ).toBe(1);
    // Bob's workspace has no orders of its own and cannot report on Alice's assets.
    expect(
      (await data(get('/reports/sla', fixture.bob.cookie))).overall
    ).toEqual({ orders: 0, response: empty, resolution: empty });
  });

  it('validates the window and the asset, which must belong to the workspace', async () => {
    const pump = asset('Pump');
    await refused(
      get(`/reports/sla?assetId=${pump.id}`, fixture.bob.cookie),
      404,
      'NOT_FOUND'
    );
    for (const query of [
      'since=2026-10-27T00:00:00Z&until=2026-10-01T00:00:00Z',
      'since=2025-01-01T00:00:00Z&until=2026-10-01T00:00:00Z',
      'until=2026-12-01T00:00:00Z',
    ])
      await refused(get('/reports/sla?' + query), 400, 'INVALID_DATE_RANGE');
    for (const query of ['since=yesterday', 'assetId=pump', 'priority=high'])
      await refused(get('/reports/sla?' + query), 400, 'VALIDATION_ERROR');
  });

  it('needs work-orders:read, which every role holds', async () => {
    const tokens = async (scopes: string[]) =>
      (
        await data(
          fixture.request('/auth/tokens', {
            method: 'POST',
            body: {
              name: scopes.join(' '),
              password: 'Test-only-password-2026',
              scopes,
              expiresInDays: 1,
            },
          })
        )
      ).secret as string;
    const bearer = (secret: string) =>
      fixture.request('/reports/sla', {
        cookie: '',
        origin: '',
        headers: { Authorization: 'Bearer ' + secret },
      });
    await data(bearer(await tokens(['work-orders:read'])));
    await refused(
      bearer(await tokens(['reports:read'])),
      403,
      'INSUFFICIENT_SCOPE'
    );
    const invitation = await data(
      fixture.request('/account/team/invitations', {
        method: 'POST',
        body: { role: 'viewer', expiresInDays: 3 },
      })
    );
    const bob = (path: string, body: unknown) =>
      fixture.request(path, {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body,
      });
    await data(bob('/account/memberships/accept', { code: invitation.code }));
    await data(
      bob('/account/memberships/active', { workspaceId: fixture.alice.id })
    );
    await data(get('/reports/sla', fixture.bob.cookie));
  });
});
