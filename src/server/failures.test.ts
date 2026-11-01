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
const asset = (name: string) =>
  data(send('/assets', { name, equipmentType: 'Pump' }));
/** A completed corrective order with a failure report and some cost. */
async function failure(
  assetId: string,
  report: Record<string, unknown>,
  costs = { hours: 0, rate: 0 }
) {
  const order = await data(
    send('/work-orders', {
      title: 'Repair',
      assetId,
      maintenanceType: 'corrective',
      ...report,
    })
  );
  if (costs.hours)
    await data(
      send('/work-orders/' + order.id + '/labor', {
        technician: 'Ana',
        hours: costs.hours,
        hourlyRate: costs.rate,
      })
    );
  await data(
    send(
      '/work-orders/' + order.id,
      { status: 'in_progress', version: order.version },
      'PATCH'
    )
  );
  return data(
    send(
      '/work-orders/' + order.id,
      { status: 'completed', version: order.version + 1 },
      'PATCH'
    )
  );
}

describe('failure catalogue', () => {
  it('offers standard codes and lets a workspace add, rename and retire its own', async () => {
    const catalog = (await data(fixture.request('/failure-codes'))).items;
    expect(
      catalog.filter((item: { kind: string }) => item.kind === 'problem').length
    ).toBeGreaterThan(5);
    expect(catalog[0]).toMatchObject({
      id: null,
      kind: 'problem',
      code: 'BRK',
      standard: true,
      active: true,
    });
    const created = await data(
      send('/failure-codes', {
        kind: 'cause',
        code: ' seal-dry ',
        label: 'Seal ran dry',
      })
    );
    expect(created).toMatchObject({
      code: 'SEAL-DRY',
      kind: 'cause',
      standard: false,
    });
    for (const [body, code] of [
      [{ kind: 'cause', code: 'SEAL-DRY', label: 'Again' }, 'CODE_EXISTS'],
      [{ kind: 'problem', code: 'LEAK', label: 'Shadow' }, 'CODE_EXISTS'],
    ] as const) {
      const response = await send('/failure-codes', body);
      expect(response.status).toBe(409);
      expect((await response.json()).error.code).toBe(code);
    }
    expect(
      (await send('/failure-codes', { kind: 'cause', code: 'x', label: 'Y' }))
        .status
    ).toBe(400);
    const renamed = await data(
      send(
        '/failure-codes/' + created.id,
        { label: 'Seal ran dry on start-up' },
        'PATCH'
      )
    );
    expect(renamed.label).toBe('Seal ran dry on start-up');
    expect(
      (
        await fixture.request('/failure-codes/' + created.id, {
          method: 'PATCH',
          cookie: fixture.bob.cookie,
          body: { active: false },
        })
      ).status
    ).toBe(404);
    // Codes are validated against the catalogue; retired ones are refused for new reports.
    const pump = await asset('Pump 1');
    const order = await data(
      send('/work-orders', {
        title: 'Seal',
        assetId: pump.id,
        causeCode: 'seal-dry',
      })
    );
    expect(order.failure.causeCode).toBe('SEAL-DRY');
    await data(
      send('/failure-codes/' + created.id, { active: false }, 'PATCH')
    );
    const refused = await send('/work-orders', {
      title: 'Seal again',
      causeCode: 'SEAL-DRY',
    });
    expect(refused.status).toBe(400);
    expect((await refused.json()).error.code).toBe('UNKNOWN_FAILURE_CODE');
    expect(
      (await send('/work-orders', { title: 'Bad', problemCode: 'NOPE' })).status
    ).toBe(400);
    // The retired code stays on the order that used it.
    expect(
      (await data(fixture.request('/work-orders/' + order.id))).failure
    ).toMatchObject({ causeCode: 'SEAL-DRY' });
    // Re-saving the report, as the form does, keeps it and records the rest.
    const resaved = await data(
      send(
        '/work-orders/' + order.id,
        {
          problemCode: null,
          causeCode: 'seal-dry',
          remedyCode: 'REPLACE',
          downtimeMinutes: 30,
          version: order.version,
        },
        'PATCH'
      )
    );
    expect(resaved.failure).toEqual({
      problemCode: null,
      causeCode: 'SEAL-DRY',
      remedyCode: 'REPLACE',
      downtimeMinutes: 30,
    });
  });

  it('records, keeps and clears the failure report through PATCH', async () => {
    const order = await data(send('/work-orders', { title: 'Noise' }));
    expect(order.failure).toEqual({
      problemCode: null,
      causeCode: null,
      remedyCode: null,
      downtimeMinutes: null,
    });
    const coded = await data(
      send(
        '/work-orders/' + order.id,
        {
          problemCode: 'NOISE',
          causeCode: 'LOOSE',
          remedyCode: 'ADJUST',
          downtimeMinutes: 35,
          version: 1,
        },
        'PATCH'
      )
    );
    expect(coded.failure).toEqual({
      problemCode: 'NOISE',
      causeCode: 'LOOSE',
      remedyCode: 'ADJUST',
      downtimeMinutes: 35,
    });
    const renamed = await data(
      send(
        '/work-orders/' + order.id,
        { title: 'Noise B', version: 2 },
        'PATCH'
      )
    );
    expect(renamed.failure.problemCode).toBe('NOISE');
    const cleared = await data(
      send('/work-orders/' + order.id, { causeCode: null, version: 3 }, 'PATCH')
    );
    expect(cleared.failure).toMatchObject({
      problemCode: 'NOISE',
      causeCode: null,
    });
    expect(
      (
        await send(
          '/work-orders/' + order.id,
          { downtimeMinutes: -1, version: 4 },
          'PATCH'
        )
      ).status
    ).toBe(400);
  });
});

describe('failure Pareto', () => {
  it('ranks failure modes and assets with downtime, cost and the vital few', async () => {
    const pump = await asset('Pump 1');
    const press = await asset('Press 2');
    for (let index = 0; index < 3; index += 1)
      await failure(
        pump.id,
        { problemCode: 'LEAK', causeCode: 'WEAR', downtimeMinutes: 30 },
        { hours: 1, rate: 50 }
      );
    await failure(press.id, { problemCode: 'VIB', downtimeMinutes: 120 });
    await failure(press.id, {});
    // Planned work and open orders are not failures.
    await data(
      send('/work-orders', {
        title: 'Lubricate',
        assetId: press.id,
        maintenanceType: 'preventive',
      })
    );
    const byProblem = await data(fixture.request('/reliability/pareto'));
    expect(byProblem.totals).toEqual({
      failures: 5,
      downtimeMinutes: 210,
      cost: 150,
      codedPercent: 80,
    });
    expect(
      byProblem.rows.map((row: { key: string | null; failures: number }) => [
        row.key,
        row.failures,
      ])
    ).toEqual([
      ['LEAK', 3],
      ['VIB', 1],
      [null, 1],
    ]);
    expect(byProblem.rows[0]).toMatchObject({
      label: 'Leak',
      downtimeMinutes: 90,
      cost: 150,
      share: 60,
      cumulativeShare: 60,
    });
    expect(byProblem.rows[2]).toMatchObject({
      label: 'Not coded',
      cumulativeShare: 100,
    });
    expect(byProblem.vitalFew).toBe(2);
    const byAsset = await data(fixture.request('/reliability/pareto?by=asset'));
    expect(byAsset.rows.map((row: { label: string }) => row.label)).toEqual([
      'Pump 1',
      'Press 2',
    ]);
    const byCause = await data(
      fixture.request('/reliability/pareto?by=cause&assetId=' + press.id)
    );
    expect(byCause.rows).toEqual([
      expect.objectContaining({ key: null, failures: 2 }),
    ]);
    // Outside the window nothing counts.
    const old = await data(
      fixture.request(
        '/reliability/pareto?until=' +
          new Date(fixture.now() - 86400000).toISOString()
      )
    );
    expect(old.totals.failures).toBe(0);
    expect(old.rows).toEqual([]);
    for (const query of ['by=nothing', 'since=2020-01-01T00:00:00Z'])
      expect(
        (await fixture.request('/reliability/pareto?' + query)).status
      ).toBe(400);
    expect(
      (
        await fixture.request('/reliability/pareto', {
          cookie: fixture.bob.cookie,
        })
      ).status
    ).toBe(200);
    expect(
      (
        await data(
          fixture.request('/reliability/pareto', { cookie: fixture.bob.cookie })
        )
      ).totals.failures
    ).toBe(0);
  });
});
