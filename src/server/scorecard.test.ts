// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  maintenanceScorecard,
  SCORECARD_RATE,
  type MaintenanceScorecard,
} from './operations';
import {
  AFTER_OCTOBER,
  fixture,
  labor,
  metric,
  october,
  order,
  setupScorecardFixture,
  t,
} from './scorecard.fixtures';

setupScorecardFixture();

describe('the scorecard of an empty workspace', () => {
  it('lists every metric with its definition and nothing to report', () => {
    const card = october();
    expect(card.period).toBe('month');
    expect(card.current).toMatchObject({
      label: 'October 2026',
      since: '2026-10-01T00:00:00.000Z',
      until: '2026-10-31T23:59:59.999Z',
      partial: false,
    });
    expect(card.previous.label).toBe('September 2026');
    expect(card.metrics.map((item) => item.key)).toEqual([
      'plannedWork',
      'reactiveWork',
      'pmCompliance',
      'scheduleCompliance',
      'backlogWeeks',
      'backlogAge',
      'responseTime',
      'mttr',
      'mtbf',
      'oee',
      'maintenanceCost',
      'inventoryValue',
      'inventoryTurns',
      'stockOuts',
    ]);
    expect(card.summary).toEqual({
      onTarget: 0,
      watch: 0,
      offTarget: 0,
      noData: 14,
    });
    expect(metric(card, 'plannedWork')).toMatchObject({
      value: null,
      previous: null,
      trend: null,
      improving: null,
      status: 'no-data',
      note: 'No labor was booked in this period.',
      reference: 'SMRP planned work',
      target: { better: 'higher', good: { min: 85, max: null } },
    });
    // Zero cost is a value, but there is nothing to compare its change with.
    expect(metric(card, 'maintenanceCost')).toMatchObject({
      value: 0,
      previous: 0,
      trend: 'flat',
      status: 'no-data',
      note: 'The target is a change from the previous period, which had nothing to compare with.',
    });
    expect(card.costs).toEqual({ byType: [], byAsset: [], assets: 0 });
    expect(card.generatedAt).toBe('2026-11-02T00:00:00.000Z');
  });

  it('refuses a period that has not started', () => {
    expect(() =>
      maintenanceScorecard(
        fixture.db,
        fixture.alice.id,
        fixture.alice.id,
        { period: 'quarter', at: '2027-01-01T00:00:00.000Z' },
        AFTER_OCTOBER
      )
    ).toThrow(expect.objectContaining({ status: 400, code: 'INVALID_PERIOD' }));
  });

  it('reports a period that began this very millisecond', () => {
    const start = Date.parse('2026-11-01T00:00:00.000Z');
    const card = maintenanceScorecard(
      fixture.db,
      fixture.alice.id,
      fixture.alice.id,
      { period: 'month' },
      start
    );
    expect(card.current).toMatchObject({
      since: '2026-11-01T00:00:00.000Z',
      until: '2026-11-01T00:00:00.000Z',
      partial: true,
    });
    expect(metric(card, 'mttr').facts[0]).toMatchObject({
      key: 'repairs',
      current: 0,
    });
  });
});

describe('a period still running', () => {
  it('compares it with the same span of the period before', () => {
    const preventive = order({
      type: 'preventive',
      createdAt: t('10-01T00:00'),
    });
    labor(preventive, t('11-03T00:00'), 2, 50);
    labor(preventive, t('10-05T00:00'), 1, 50);
    labor(preventive, t('10-20T00:00'), 9, 50);
    const card = maintenanceScorecard(
      fixture.db,
      fixture.alice.id,
      fixture.alice.id,
      { period: 'month' },
      Date.parse('2026-11-10T12:00:00.000Z')
    );
    expect(card.current).toMatchObject({
      label: 'November 2026',
      until: '2026-11-10T12:00:00.000Z',
      partial: true,
    });
    expect(card.previous).toMatchObject({
      label: 'October 2026',
      until: '2026-10-10T12:00:00.000Z',
      partial: true,
    });
    expect(metric(card, 'maintenanceCost')).toMatchObject({
      value: 100,
      previous: 50,
      status: 'off-target',
    });
  });
});

describe('GET /reports/scorecard', () => {
  const PASSWORD = 'Test-only-password-2026';
  async function body<T = MaintenanceScorecard>(
    response: Promise<Response>,
    status = 200
  ) {
    const value = await response;
    expect(value.status, await value.clone().text()).toBe(status);
    return (await value.json()) as {
      data: T;
      error: { code: string; message: string };
    };
  }
  async function token(scopes: string[]) {
    const minted = await fixture.request('/auth/tokens', {
      method: 'POST',
      body: { name: 'Scorecard', password: PASSWORD, scopes, expiresInDays: 1 },
    });
    return ((await minted.json()) as { data: { secret: string } }).data.secret;
  }
  const withToken = (secret: string, query = '') =>
    fixture.request('/reports/scorecard' + query, {
      cookie: '',
      origin: '',
      headers: { Authorization: 'Bearer ' + secret },
    });

  it('reports the running month for the workspace and nobody else', async () => {
    labor(
      order({ type: 'preventive', createdAt: t('10-01T00:00') }),
      t('10-02T00:00'),
      3
    );
    const own = await body(fixture.request('/reports/scorecard'));
    expect(own.data.current).toMatchObject({
      label: 'October 2026',
      until: '2026-10-28T00:00:00.000Z',
      partial: true,
    });
    expect(own.data.previous).toMatchObject({
      label: 'September 2026',
      until: '2026-09-28T00:00:00.000Z',
    });
    expect(metric(own.data, 'plannedWork').value).toBe(100);
    const other = await body(
      fixture.request('/reports/scorecard', { cookie: fixture.bob.cookie })
    );
    expect(metric(other.data, 'plannedWork').value).toBeNull();
    expect(other.data.summary.noData).toBe(14);
  });

  it('reports a chosen quarter', async () => {
    const quarter = await body(
      fixture.request(
        '/reports/scorecard?period=quarter&at=2026-08-15T10:00:00%2B02:00'
      )
    );
    expect(quarter.data).toMatchObject({
      period: 'quarter',
      current: { label: 'Q3 2026', partial: false },
      previous: { label: 'Q2 2026' },
    });
  });

  it('validates the period and the date', async () => {
    for (const query of [
      '?period=year',
      '?at=yesterday',
      '?at=2026-10-01',
      '?assetId=00000000-0000-4000-8000-000000000000',
    ])
      expect(
        (await body(fixture.request('/reports/scorecard' + query), 400)).error
          .code,
        query
      ).toBe('VALIDATION_ERROR');
    expect(
      (
        await body(
          fixture.request('/reports/scorecard?at=2026-11-01T00:00:00Z'),
          400
        )
      ).error.code
    ).toBe('INVALID_PERIOD');
  });

  it('needs the inventory and production read scopes on a token', async () => {
    const narrow = await token(['work-orders:read']);
    const refused = await body(withToken(narrow), 403);
    expect(refused.error).toEqual({
      code: 'INSUFFICIENT_SCOPE',
      message:
        'The scorecard also needs the inventory:read and production:read scopes.',
    });
    const partial = await token(['work-orders:read', 'inventory:read']);
    expect((await body(withToken(partial), 403)).error.message).toBe(
      'The scorecard also needs the production:read scope.'
    );
    const response = await withToken(await token(['inventory:read']));
    expect(response.status).toBe(403);
    expect(response.headers.get('WWW-Authenticate')).toContain(
      'insufficient_scope'
    );
    const full = await token([
      'work-orders:read',
      'inventory:read',
      'production:read',
    ]);
    expect((await body(withToken(full, '?period=quarter'))).data.period).toBe(
      'quarter'
    );
  });

  it(`opens ${SCORECARD_RATE.maximum} scorecards a minute per caller`, async () => {
    for (let index = 0; index < SCORECARD_RATE.maximum; index++)
      await body(fixture.request('/reports/scorecard'));
    const refused = await fixture.request('/reports/scorecard');
    expect(refused.status).toBe(429);
    expect((await refused.json()).error.code).toBe('RATE_LIMITED');
    expect(refused.headers.get('Retry-After')).toBe('60');
    // A period that has not started is refused before it is counted.
    expect(
      (
        await body(
          fixture.request('/reports/scorecard?at=2027-01-01T00:00:00Z'),
          400
        )
      ).error.code
    ).toBe('INVALID_PERIOD');
    await body(
      fixture.request('/reports/scorecard', { cookie: fixture.bob.cookie })
    );
    fixture.advance(SCORECARD_RATE.windowMs);
    await body(fixture.request('/reports/scorecard'));
  });

  it('is open to every workspace role, viewers included', async () => {
    labor(order({ createdAt: t('10-01T00:00') }), t('10-01T02:00'), 2);
    const invite = await body<{ code: string }>(
      fixture.request('/account/team/invitations', {
        method: 'POST',
        body: { role: 'viewer', expiresInDays: 3 },
      }),
      201
    );
    await body(
      fixture.request('/account/memberships/accept', {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body: { code: invite.data.code },
      }),
      201
    );
    await body(
      fixture.request('/account/memberships/active', {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body: { workspaceId: fixture.alice.id },
      })
    );
    const shared = await body(
      fixture.request('/reports/scorecard', { cookie: fixture.bob.cookie })
    );
    expect(metric(shared.data, 'reactiveWork').value).toBe(100);
  });
});
