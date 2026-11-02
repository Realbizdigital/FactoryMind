// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { WEIBULL_PLOT_POINTS } from './operations';
import { LIFE_ORDER_LIMIT } from './operations/service-lives';
import {
  asset,
  fixture,
  history,
  HOUR,
  iso,
  post,
  quantiles,
  setupWeibullFixture,
  storeOrder,
  weibull,
} from './weibull.fixtures';

setupWeibullFixture();

describe('Weibull life analysis', () => {
  it('reports no fit or interval for lives without spread, and no interval under an hour', async () => {
    // A site-wide event: pumps registered together each logged a failure seconds apart.
    const start = fixture.now() - 1100 * HOUR;
    for (const count of [3, 12]) {
      const type = 'Booster ' + count;
      for (let index = 0; index < count; index += 1) {
        const pump = await asset(`${type} #${index}`, type);
        fixture.db
          .prepare('UPDATE assets SET created_at = ? WHERE id = ?')
          .run(iso(start), pump.id);
        storeOrder(
          pump.id,
          'corrective',
          null,
          start + 1000 * HOUR + index * 5000,
          start + 1001 * HOUR
        );
      }
      const report = await weibull(
        `equipmentType=${encodeURIComponent(type)}&since=${iso(start)}&until=${iso(start + 1002 * HOUR)}&preventiveCost=100&correctiveCost=1000`
      );
      expect(report).toMatchObject({
        status: 'insufficient-data',
        headline: null,
        regression: null,
        likelihood: null,
        derived: null,
        pattern: null,
        interval: null,
        data: { failures: count },
      });
      expect(report.interpretation).toMatch(
        new RegExp(
          `^The ${count} failures came after the same, or almost the same, time in service`
        )
      );
    }
    // A millisecond, an hour and over two years: no single failure mode spreads so far.
    const spread = await history(
      'Mixed',
      Date.parse('2023-01-01T00:00:00.000Z'),
      [1 / HOUR, 1, 20000]
    );
    const mixed = await weibull(
      `assetId=${spread.id}&until=${iso(spread.end)}&preventiveCost=1&correctiveCost=10`
    );
    expect(mixed).toMatchObject({
      status: 'insufficient-data',
      headline: null,
      interval: null,
    });
    expect(mixed.interpretation).toMatch(
      /^The lives of the 3 failures spread over so many orders of magnitude that the shape β would be below 0\.1/
    );
    // The cheapest age would be minutes: no schedule can follow it.
    const { id, end } = await history(
      'Fragile',
      Date.parse('2024-01-01T00:00:00.000Z'),
      quantiles(1.2, 1000, 6)
    );
    const report = await weibull(
      `assetId=${id}&until=${iso(end)}&preventiveCost=0.001&correctiveCost=1000000000`
    );
    expect(report.pattern).toBe('wear-out');
    expect(report.interval).toMatchObject({
      recommended: false,
      hours: null,
      reason: expect.stringMatching(
        /^The cheapest replacement age is under 1 hour/
      ),
    });
  });

  it('bounds the orders read and the probability plot', async () => {
    const start = Date.parse('2024-01-01T00:00:00.000Z');
    const { id } = await history('Busy', start, []);
    const insert = fixture.db.prepare(
      "INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, maintenance_type, started_at, completed_at, version, created_at, updated_at) VALUES (?, ?, ?, 'Seeded', '', 'medium', 'completed', 'corrective', ?, ?, 1, ?, ?)"
    );
    fixture.db.exec('BEGIN');
    for (let index = 1; index <= LIFE_ORDER_LIMIT + 1; index += 1) {
      const at = iso(start + index * HOUR + (index % 7) * 60000);
      insert.run(randomUUID(), fixture.alice.id, id, at, at, at, at);
    }
    fixture.db.exec('COMMIT');
    const report = await weibull(`assetId=${id}`);
    expect(report.data).toMatchObject({
      ordersRead: LIFE_ORDER_LIMIT,
      truncated: true,
    });
    // The oldest order is left out, so lives are traced from the oldest one read.
    expect(report.window.since).toBe(iso(start + 2 * HOUR + 2 * 60000));
    expect(report.data.failures).toBe(LIFE_ORDER_LIMIT - 1);
    expect(report.plot.points).toHaveLength(WEIBULL_PLOT_POINTS);
    expect(report.plot.truncated).toBe(true);
    const hours = report.plot.points.map((point) => point.hours);
    expect(hours).toEqual([...hours].sort((a, b) => a - b));
  });

  it('validates the scope, window, costs and ages', async () => {
    const pump = await asset('Pump 1');
    const now = fixture.now();
    for (const query of [
      '',
      `assetId=${pump.id}&equipmentType=Pump`,
      'equipmentType=',
      `assetId=${pump.id}&preventiveCost=10`,
      `assetId=${pump.id}&preventiveCost=0&correctiveCost=10`,
      `assetId=${pump.id}&preventiveCost=x&correctiveCost=10`,
      `assetId=${pump.id}&problemCode=a`,
      `assetId=${pump.id}&ages=0`,
      `assetId=${pump.id}&ages=1,2,3,4,5,6,7`,
      `assetId=${pump.id}&ages=-5`,
      `assetId=${pump.id}&ages=2000000`,
      `assetId=${pump.id}&since=yesterday`,
      `assetId=${pump.id}&unknown=1`,
      'assetId=not-a-uuid',
    ]) {
      const response = await fixture.request('/reliability/weibull?' + query);
      expect(response.status, query).toBe(400);
      expect((await response.json()).error.code, query).toBe(
        'VALIDATION_ERROR'
      );
    }
    for (const [since, until] of [
      [now - HOUR, now - 2 * HOUR],
      [now - 3654 * 86400000, now],
      [now - HOUR, now + 3600000],
    ]) {
      const response = await fixture.request(
        `/reliability/weibull?assetId=${pump.id}&since=${iso(since)}&until=${iso(until)}`
      );
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe('INVALID_DATE_RANGE');
    }
    expect(
      (
        await weibull(
          `assetId=${pump.id}&since=${iso(now - 3653 * 86400000)}&until=${iso(now)}`
        )
      ).status
    ).toBe('insufficient-data');
    // Created after the window ends: no life to analyse.
    const early = await weibull(`assetId=${pump.id}&until=${iso(now - HOUR)}`);
    expect(early.scope.assets).toBe(0);
  });

  it('keeps accounts apart and requires the work-orders:read scope', async () => {
    const { id } = await history(
      'Private pump',
      Date.parse('2026-01-01T00:00:00.000Z'),
      [100, 200, 300]
    );
    expect((await weibull(`assetId=${id}`)).data.failures).toBe(3);
    const foreign = await fixture.request(
      `/reliability/weibull?assetId=${id}`,
      {
        cookie: fixture.bob.cookie,
      }
    );
    expect(foreign.status).toBe(404);
    const pooled = await weibull('equipmentType=Pump', fixture.bob.cookie);
    expect(pooled.scope.assets).toBe(0);
    expect(pooled.data.ordersRead).toBe(0);
    const mint = async (scopes: string[]) =>
      (
        await post('/auth/tokens', {
          name: scopes.join(' '),
          password: 'Test-only-password-2026',
          scopes,
          expiresInDays: 1,
        })
      ).secret as string;
    const as = (secret: string) =>
      fixture.request(`/reliability/weibull?assetId=${id}`, {
        cookie: '',
        origin: '',
        headers: { Authorization: 'Bearer ' + secret },
      });
    const denied = await as(await mint(['assets:read', 'work-orders:write']));
    expect(denied.status).toBe(403);
    expect((await denied.json()).error.code).toBe('INSUFFICIENT_SCOPE');
    const allowed = await as(await mint(['work-orders:read']));
    expect(allowed.status).toBe(200);
    expect((await allowed.json()).data.data.failures).toBe(3);
  });
});
