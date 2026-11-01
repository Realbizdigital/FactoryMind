// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { transaction } from './database';
import { PRODUCTION_RUN_LIMIT } from './operations/production';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
const HOUR = 3600000;
const hoursAgo = (hours: number) =>
  new Date(fixture.now() - hours * HOUR).toISOString();
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return value.status === 204 ? null : (await value.json()).data;
}
const asset = (name = 'Press', cookie?: string) =>
  data(
    fixture.request('/assets', {
      method: 'POST',
      cookie,
      body: { name, equipmentType: 'Press' },
    })
  );
/** An eight-hour shift ending `endHoursAgo` hours before now. */
const shift = (assetId: string, endHoursAgo = 1, extra = {}) => ({
  assetId,
  startedAt: hoursAgo(endHoursAgo + 8),
  endedAt: hoursAgo(endHoursAgo),
  plannedMinutes: 480,
  downtimeMinutes: 60,
  downtimeReasons: [{ reason: 'Changeover', minutes: 45 }],
  idealCycleSeconds: 30,
  totalCount: 700,
  goodCount: 665,
  ...extra,
});
const record = (body: unknown) =>
  data(fixture.request('/production-runs', { method: 'POST', body }));
const send = (body: unknown, method = 'POST', path = '/production-runs') =>
  fixture.request(path, { method, body });

describe('production run records', () => {
  it('stores a run with its measured OEE and lists newest first', async () => {
    const press = await asset();
    const created = await record(shift(press.id, 9));
    expect(created).toMatchObject({
      assetId: press.id,
      startedAt: hoursAgo(17),
      endedAt: hoursAgo(9),
      notes: '',
      version: 1,
      downtimeReasons: [{ reason: 'Changeover', minutes: 45 }],
      oee: {
        availabilityPercent: 87.5,
        performancePercent: 83.33,
        qualityPercent: 95,
        oeePercent: 69.27,
        losses: {
          availabilityMinutes: 60,
          performanceMinutes: 70,
          qualityMinutes: 17.5,
        },
      },
    });
    const later = await record({
      ...shift(press.id, 1),
      downtimeMinutes: undefined,
      downtimeReasons: undefined,
      totalCount: 800,
      goodCount: 800,
    });
    expect(later.downtimeMinutes).toBe(0);
    const listed = await data(fixture.request('/production-runs'));
    expect(listed.items.map((item: { id: string }) => item.id)).toEqual([
      later.id,
      created.id,
    ]);
    const filtered = await data(
      fixture.request(
        '/production-runs?until=' + encodeURIComponent(hoursAgo(12))
      )
    );
    expect(filtered.total).toBe(1);
    expect(
      (
        await data(
          fixture.request(
            '/production-runs?since=' +
              encodeURIComponent(hoursAgo(12)) +
              '&assetId=' +
              press.id
          )
        )
      ).items[0].id
    ).toBe(later.id);
    expect(
      await data(fixture.request('/production-runs/' + created.id))
    ).toEqual(created);
  });

  it('explains inconsistent runs and rejects malformed input', async () => {
    const press = await asset();
    const inconsistent = await send(
      shift(press.id, 1, { totalCount: 900, goodCount: 900 })
    );
    expect(inconsistent.status).toBe(400);
    expect(await inconsistent.json()).toMatchObject({
      error: {
        code: 'INCONSISTENT_RUN',
        message: expect.stringContaining('ideal cycle time'),
      },
    });
    for (const change of [
      { plannedMinutes: 0 },
      { idealCycleSeconds: 0 },
      { totalCount: 1.5 },
      {
        downtimeReasons: [
          { reason: 'Jam', minutes: 1 },
          { reason: 'jam', minutes: 1 },
        ],
      },
      { extra: true },
      { startedAt: 'yesterday' },
    ])
      expect(
        (await send(shift(press.id, 1, change))).status,
        JSON.stringify(change)
      ).toBe(400);
    expect(
      (await send(shift(press.id, 1, { endedAt: hoursAgo(-1) }))).status
    ).toBe(400);
  });

  it('refuses retired and foreign assets', async () => {
    const retired = await asset('Old press');
    await data(
      fixture.request('/assets/' + retired.id, {
        method: 'PATCH',
        body: { status: 'retired', version: 1 },
      })
    );
    const response = await send(shift(retired.id));
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe('ASSET_RETIRED');
    const foreign = await asset('Foreign', fixture.bob.cookie);
    expect((await send(shift(foreign.id))).status).toBe(404);
    const mine = await record(shift((await asset()).id));
    expect(
      (
        await fixture.request('/production-runs/' + mine.id, {
          cookie: fixture.bob.cookie,
        })
      ).status
    ).toBe(404);
  });

  it('revalidates merged edits with optimistic versions', async () => {
    const press = await asset();
    const other = await asset('Second press');
    const created = await record(shift(press.id));
    const path = '/production-runs/' + created.id;
    const over = await send({ goodCount: 701, version: 1 }, 'PATCH', path);
    expect((await over.json()).error.code).toBe('INCONSISTENT_RUN');
    const edited = await data(
      send(
        { goodCount: 700, assetId: other.id, notes: 'Recount', version: 1 },
        'PATCH',
        path
      )
    );
    expect(edited).toMatchObject({
      assetId: other.id,
      goodCount: 700,
      totalCount: 700,
      notes: 'Recount',
      version: 2,
      oee: { qualityPercent: 100 },
    });
    expect(
      (await send({ notes: 'Stale', version: 1 }, 'PATCH', path)).status
    ).toBe(409);
    expect((await send({ version: 2 }, 'PATCH', path)).status).toBe(400);
    await data(
      fixture.request('/assets/' + press.id, {
        method: 'PATCH',
        body: { status: 'retired', version: 1 },
      })
    );
    expect(
      (await send({ assetId: press.id, version: 2 }, 'PATCH', path)).status
    ).toBe(409);
    expect((await send({ version: 1 }, 'DELETE', path)).status).toBe(409);
    await data(send({ version: 2 }, 'DELETE', path));
    expect((await fixture.request(path)).status).toBe(404);
    const events = (await data(fixture.request('/audit'))).items.map(
      (item: { event: string }) => item.event
    );
    expect(events).toEqual(
      expect.arrayContaining([
        'production_run.created',
        'production_run.updated',
        'production_run.deleted',
      ])
    );
  });

  it('limits the number of runs per account', async () => {
    const press = await asset();
    const stamp = new Date(fixture.now()).toISOString();
    transaction(fixture.db, () => {
      for (let index = 0; index < PRODUCTION_RUN_LIMIT; index += 1)
        fixture.db
          .prepare(
            "INSERT INTO production_runs VALUES (?, ?, ?, ?, ?, 60, 0, 1, 0, 0, '[]', '', 1, ?, ?)"
          )
          .run(
            randomUUID(),
            fixture.alice.id,
            press.id,
            hoursAgo(2),
            hoursAgo(1),
            stamp,
            stamp
          );
    });
    const response = await send(shift(press.id));
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe('STORAGE_LIMIT');
  });
});

describe('OEE report', () => {
  async function plant() {
    const press = await asset('Press');
    const lathe = await asset('Lathe');
    await record(shift(press.id, 30));
    await record(
      shift(press.id, 1, {
        plannedMinutes: 240,
        downtimeMinutes: 30,
        downtimeReasons: [
          { reason: 'Jam', minutes: 20 },
          { reason: 'Changeover', minutes: 5 },
        ],
        idealCycleSeconds: 60,
        totalCount: 200,
        goodCount: 190,
      })
    );
    await record(
      shift(lathe.id, 2, {
        downtimeMinutes: 0,
        downtimeReasons: [],
        idealCycleSeconds: 40,
        totalCount: 690,
        goodCount: 690,
      })
    );
    return { press, lathe };
  }

  it('combines runs overall, by asset worst first and by day, with a downtime Pareto', async () => {
    const { press, lathe } = await plant();
    const report = await data(fixture.request('/oee'));
    expect(report).toMatchObject({
      since: new Date(fixture.now() - 30 * 86400000).toISOString(),
      until: new Date(fixture.now()).toISOString(),
      assetId: null,
      runCount: 3,
      overall: {
        plannedMinutes: 1200,
        runMinutes: 1110,
        totalCount: 1590,
        goodCount: 1545,
      },
      downtime: [
        { reason: 'Changeover', minutes: 50, cumulativePercent: 55.56 },
        { reason: 'Jam', minutes: 20, cumulativePercent: 77.78 },
        { reason: 'Unclassified', minutes: 20, cumulativePercent: 100 },
      ],
    });
    // Fully productive time: 332.5 + 190 + 460 minutes over 1200 planned.
    expect(report.overall.fullyProductiveMinutes).toBe(982.5);
    expect(report.overall.oeePercent).toBe(81.88);
    expect(
      report.assets.map((item: { assetId: string; runCount: number }) => [
        item.assetId,
        item.runCount,
      ])
    ).toEqual([
      [press.id, 2],
      [lathe.id, 1],
    ]);
    expect(report.assets[1]).toMatchObject({
      name: 'Lathe',
      availabilityPercent: 100,
      qualityPercent: 100,
      oeePercent: 95.83,
    });
    expect(report.daily.map((item: { date: string }) => item.date)).toEqual(
      [
        ...new Set(
          [hoursAgo(38), hoursAgo(10), hoursAgo(9)].map((value) =>
            value.slice(0, 10)
          )
        ),
      ].sort()
    );
  });

  it('narrows by asset and window and validates the range', async () => {
    const { press, lathe } = await plant();
    const single = await data(fixture.request('/oee?assetId=' + lathe.id));
    expect(single).toMatchObject({
      assetId: lathe.id,
      runCount: 1,
      downtime: [],
    });
    const recent = await data(
      fixture.request('/oee?since=' + encodeURIComponent(hoursAgo(12)))
    );
    expect(recent.runCount).toBe(2);
    expect(
      recent.assets.map((item: { assetId: string }) => item.assetId)
    ).toEqual([press.id, lathe.id]);
    for (const query of [
      `since=${encodeURIComponent(hoursAgo(1))}&until=${encodeURIComponent(hoursAgo(2))}`,
      `since=${encodeURIComponent(hoursAgo(367 * 24))}`,
      `until=${encodeURIComponent(hoursAgo(-1))}`,
    ]) {
      const response = await fixture.request('/oee?' + query);
      expect(response.status, query).toBe(400);
      expect((await response.json()).error.code).toBe('INVALID_DATE_RANGE');
    }
    const foreign = await asset('Foreign', fixture.bob.cookie);
    expect((await fixture.request('/oee?assetId=' + foreign.id)).status).toBe(
      404
    );
    expect(
      (await data(fixture.request('/oee', { cookie: fixture.bob.cookie })))
        .overall
    ).toMatchObject({ plannedMinutes: 0, oeePercent: null });
  });

  it('is available to production tokens and included in the account export', async () => {
    const { press } = await plant();
    const minted = await data(
      fixture.request('/auth/tokens', {
        method: 'POST',
        body: {
          name: 'MES bridge',
          password: 'Test-only-password-2026',
          scopes: ['production:read'],
          expiresInDays: 1,
        },
      })
    );
    const as = (path: string, method = 'GET', body?: unknown) =>
      fixture.request(path, {
        cookie: '',
        origin: '',
        method,
        body,
        headers: { Authorization: 'Bearer ' + minted.secret },
      });
    expect((await as('/oee')).status).toBe(200);
    expect((await as('/production-runs')).status).toBe(200);
    expect((await as('/production-runs', 'POST', shift(press.id))).status).toBe(
      403
    );
    const exported = await (await fixture.request('/account/export')).json();
    expect(exported.productionRuns).toHaveLength(3);
    expect(
      exported.productionRuns[0].startedAt <=
        exported.productionRuns[1].startedAt
    ).toBe(true);
  });
});
