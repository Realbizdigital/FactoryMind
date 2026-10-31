// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { pruneDatabase, transaction } from './database';
import {
  breaches,
  describeCondition,
  RESOLVED_ALERT_LIMIT,
} from './operations/alerts';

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
  return (await (await response).json()).data;
}
async function asset(cookie?: string) {
  const response = await fixture.request('/assets', {
    method: 'POST',
    cookie,
    body: { name: 'Compressor', equipmentType: 'Compressor' },
  });
  expect(response.status).toBe(201);
  return (await response.json()).data;
}
async function rule(assetId: string, overrides: Record<string, unknown> = {}) {
  const response = await fixture.request('/alert-rules', {
    method: 'POST',
    body: {
      assetId,
      name: 'Hot bearing',
      metric: 'temperature',
      operator: 'gt',
      threshold: 80,
      ...overrides,
    },
  });
  expect(response.status).toBe(201);
  return (await response.json()).data;
}
const at = (offset: number) => new Date(fixture.now() + offset).toISOString();
function ingest(
  assetId: string,
  samples: [number, Record<string, number>][],
  batchId?: string
) {
  return fixture.request('/assets/' + assetId + '/telemetry', {
    method: 'POST',
    body: {
      ...(batchId ? { batchId } : {}),
      samples: samples.map(([offset, readings]) => ({
        recordedAt: at(offset),
        readings,
      })),
    },
  });
}
async function alerts(query = '') {
  return data(fixture.request('/alerts' + query));
}

describe('conditions', () => {
  it('compares readings with each operator at the threshold boundary', () => {
    expect([breaches(80, 'gt', 80), breaches(81, 'gt', 80)]).toEqual([
      false,
      true,
    ]);
    expect([breaches(80, 'gte', 80), breaches(79, 'gte', 80)]).toEqual([
      true,
      false,
    ]);
    expect([breaches(80, 'lt', 80), breaches(79, 'lt', 80)]).toEqual([
      false,
      true,
    ]);
    expect([breaches(80, 'lte', 80), breaches(81, 'lte', 80)]).toEqual([
      true,
      false,
    ]);
    expect(
      describeCondition({ metric: 'pressure', operator: 'lte', threshold: 2 })
    ).toBe('pressure <= 2');
  });
});

describe('alert rules', () => {
  it('creates, filters, edits and versions owned rules', async () => {
    const first = await asset();
    const second = await asset();
    const created = await rule(first.id, { severity: 'critical' });
    expect(created).toMatchObject({
      assetId: first.id,
      operator: 'gt',
      threshold: 80,
      severity: 'critical',
      enabled: true,
      createWorkOrder: false,
      version: 1,
    });
    await rule(second.id);
    expect((await data(fixture.request('/alert-rules'))).total).toBe(2);
    const filtered = await data(
      fixture.request('/alert-rules?assetId=' + first.id)
    );
    expect(filtered.items.map((item: { id: string }) => item.id)).toEqual([
      created.id,
    ]);
    const edited = await data(
      fixture.request('/alert-rules/' + created.id, {
        method: 'PATCH',
        body: { threshold: 90, enabled: false, version: 1 },
      })
    );
    expect(edited).toMatchObject({
      threshold: 90,
      enabled: false,
      severity: 'critical',
      name: 'Hot bearing',
      version: 2,
    });
    const stale = await fixture.request('/alert-rules/' + created.id, {
      method: 'PATCH',
      body: { threshold: 1, version: 1 },
    });
    expect(stale.status).toBe(409);
    const empty = await fixture.request('/alert-rules/' + created.id, {
      method: 'PATCH',
      body: { version: 2 },
    });
    expect(empty.status).toBe(400);
  });

  it('rejects invalid conditions and foreign assets', async () => {
    const owned = await asset();
    const foreign = await asset(fixture.bob.cookie);
    for (const body of [
      {
        assetId: owned.id,
        name: 'x',
        metric: 't',
        operator: 'eq',
        threshold: 1,
      },
      {
        assetId: owned.id,
        name: '',
        metric: 't',
        operator: 'gt',
        threshold: 1,
      },
      { assetId: owned.id, name: 'x', metric: 't', operator: 'gt' },
      {
        assetId: owned.id,
        name: 'x',
        metric: 't',
        operator: 'gt',
        threshold: 1,
        extra: true,
      },
    ])
      expect(
        (await fixture.request('/alert-rules', { method: 'POST', body }))
          .status,
        JSON.stringify(body)
      ).toBe(400);
    expect(
      (
        await fixture.request('/alert-rules', {
          method: 'POST',
          body: {
            assetId: foreign.id,
            name: 'Not mine',
            metric: 'temperature',
            operator: 'gt',
            threshold: 1,
          },
        })
      ).status
    ).toBe(404);
    const created = await rule(owned.id);
    for (const method of ['GET', 'PATCH', 'DELETE'])
      expect(
        (
          await fixture.request('/alert-rules/' + created.id, {
            method,
            cookie: fixture.bob.cookie,
            ...(method === 'GET' ? {} : { body: { version: 1, name: 'x' } }),
          })
        ).status,
        method
      ).toBe(method === 'DELETE' ? 400 : 404);
  });

  it('limits the number of rules per account', async () => {
    const value = await asset();
    const stamp = new Date(fixture.now()).toISOString();
    transaction(fixture.db, () => {
      for (let index = 0; index < 200; index += 1)
        fixture.db
          .prepare(
            "INSERT INTO alert_rules VALUES (?, ?, ?, 'r', 'm', 'gt', 1, 'warning', 1, 0, 1, ?, ?)"
          )
          .run(randomUUID(), fixture.alice.id, value.id, stamp, stamp);
    });
    const response = await fixture.request('/alert-rules', {
      method: 'POST',
      body: {
        assetId: value.id,
        name: 'One too many',
        metric: 'm',
        operator: 'gt',
        threshold: 1,
      },
    });
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe('STORAGE_LIMIT');
  });
});

describe('alert evaluation during ingestion', () => {
  it('opens one alert per rule and tracks repeats, peaks and recovery', async () => {
    const value = await asset();
    const created = await rule(value.id);
    expect(
      (
        await ingest(value.id, [
          [-3000, { temperature: 70 }],
          [-2000, { temperature: 85 }],
          [-1000, { temperature: 95, vibration: 1 }],
        ])
      ).status
    ).toBe(201);
    let page = await alerts();
    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({
      ruleId: created.id,
      assetId: value.id,
      status: 'open',
      severity: 'warning',
      firstValue: 85,
      lastValue: 95,
      peakValue: 95,
      occurrences: 2,
      firstSeenAt: at(-2000),
      lastSeenAt: at(-1000),
      clearedAt: null,
      workOrderId: null,
      ruleName: 'Hot bearing',
    });
    await ingest(value.id, [[0, { temperature: 75 }]]);
    page = await alerts();
    expect(page.items[0]).toMatchObject({
      clearedAt: at(0),
      occurrences: 2,
      status: 'open',
    });
    // A late, older breach counts but does not move the latest reading or reopen a recovery.
    await ingest(value.id, [[-1500, { temperature: 99 }]]);
    page = await alerts();
    expect(page.items[0]).toMatchObject({
      occurrences: 3,
      lastValue: 95,
      peakValue: 99,
      lastSeenAt: at(-1000),
      clearedAt: at(0),
    });
    fixture.advance(1000);
    await ingest(value.id, [[0, { temperature: 81 }]]);
    page = await alerts();
    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({
      occurrences: 4,
      lastValue: 81,
      clearedAt: null,
    });
  });

  it('tracks minimum peaks for low-limit rules and ignores disabled rules and absent metrics', async () => {
    const value = await asset();
    await rule(value.id, {
      name: 'Low pressure',
      metric: 'pressure',
      operator: 'lte',
      threshold: 2,
    });
    await rule(value.id, { name: 'Disabled', enabled: false, threshold: 0 });
    await ingest(value.id, [
      [-2000, { pressure: 1.5, temperature: 50 }],
      [-1000, { pressure: 0.5 }],
      [0, { pressure: 1 }],
    ]);
    const page = await alerts();
    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({
      ruleName: 'Low pressure',
      peakValue: 0.5,
      lastValue: 1,
      occurrences: 3,
    });
  });

  it('does not evaluate replayed batches twice', async () => {
    const value = await asset();
    await rule(value.id);
    const batchId = randomUUID();
    await ingest(value.id, [[0, { temperature: 90 }]], batchId);
    const replay = await ingest(value.id, [[0, { temperature: 90 }]], batchId);
    expect((await replay.json()).data.replayed).toBe(true);
    expect((await alerts()).items[0].occurrences).toBe(1);
  });

  it('optionally opens a linked work order and degrades gracefully at the work-order limit', async () => {
    const value = await asset();
    await rule(value.id, { severity: 'critical', createWorkOrder: true });
    await ingest(value.id, [[0, { temperature: 120 }]]);
    const opened = (await alerts()).items[0];
    expect(opened.workOrderId).toEqual(expect.any(String));
    const order = await data(
      fixture.request('/work-orders/' + opened.workOrderId)
    );
    expect(order).toMatchObject({
      assetId: value.id,
      priority: 'critical',
      status: 'open',
      title: 'Alert: Hot bearing',
    });
    expect(order.description).toContain('temperature > 80');
    const audit = await data(fixture.request('/audit'));
    expect(audit.items.map((event: { event: string }) => event.event)).toEqual(
      expect.arrayContaining(['alert.opened', 'work_order.created'])
    );

    const other = await asset();
    await rule(other.id, { createWorkOrder: true });
    const stamp = new Date(fixture.now()).toISOString();
    transaction(fixture.db, () => {
      for (let index = 0; index < 5000; index += 1)
        fixture.db
          .prepare(
            "INSERT INTO work_orders (id, user_id, title, description, priority, status, version, created_at, updated_at) VALUES (?, ?, 'Filler', '', 'low', 'open', 1, ?, ?)"
          )
          .run(randomUUID(), fixture.alice.id, stamp, stamp);
    });
    const response = await ingest(other.id, [[0, { temperature: 120 }]]);
    expect(response.status).toBe(201);
    const capped = (await alerts('?assetId=' + other.id)).items[0];
    expect(capped).toMatchObject({ status: 'open', workOrderId: null });
  });

  it('isolates alerts by account', async () => {
    const value = await asset();
    await rule(value.id);
    await ingest(value.id, [[0, { temperature: 100 }]]);
    const mine = (await alerts()).items[0];
    expect(
      (await data(fixture.request('/alerts', { cookie: fixture.bob.cookie })))
        .total
    ).toBe(0);
    expect(
      (
        await fixture.request('/alerts/' + mine.id, {
          cookie: fixture.bob.cookie,
        })
      ).status
    ).toBe(404);
  });
});

describe('alert lifecycle', () => {
  async function openAlert() {
    const value = await asset();
    const created = await rule(value.id);
    await ingest(value.id, [[0, { temperature: 100 }]]);
    return { value, created, alert: (await alerts()).items[0] };
  }
  function patch(id: string, status: string, version: number) {
    return fixture.request('/alerts/' + id, {
      method: 'PATCH',
      body: { status, version },
    });
  }

  it('acknowledges, reopens and resolves with optimistic versions', async () => {
    const { alert } = await openAlert();
    fixture.advance(1000);
    const acknowledged = await data(patch(alert.id, 'acknowledged', 1));
    expect(acknowledged).toMatchObject({
      status: 'acknowledged',
      acknowledgedAt: at(0),
      version: 2,
    });
    expect((await patch(alert.id, 'resolved', 1)).status).toBe(409);
    const unchanged = await data(patch(alert.id, 'acknowledged', 2));
    expect(unchanged.version).toBe(2);
    const reopened = await data(patch(alert.id, 'open', 2));
    expect(reopened).toMatchObject({ status: 'open', acknowledgedAt: null });
    const resolved = await data(patch(alert.id, 'acknowledged', 3)).then(() =>
      data(patch(alert.id, 'resolved', 4))
    );
    expect(resolved).toMatchObject({
      status: 'resolved',
      resolvedAt: at(0),
      acknowledgedAt: at(0),
    });
    const closed = await patch(alert.id, 'open', 5);
    expect(closed.status).toBe(409);
    expect((await closed.json()).error.code).toBe('INVALID_TRANSITION');
  });

  it('opens a new alert for a breach after resolution and filters by state', async () => {
    const { value, alert } = await openAlert();
    await patch(alert.id, 'resolved', 1);
    fixture.advance(1000);
    await ingest(value.id, [[0, { temperature: 101 }]]);
    expect((await alerts()).total).toBe(2);
    expect((await alerts('?status=active')).items).toHaveLength(1);
    expect((await alerts('?status=resolved')).items[0].id).toBe(alert.id);
    expect((await alerts('?severity=critical')).total).toBe(0);
    expect((await fixture.request('/alerts?status=unknown')).status).toBe(400);
  });

  it('resolves the active alert and keeps history when its rule is deleted', async () => {
    const { created, alert } = await openAlert();
    expect(
      (
        await fixture.request('/alert-rules/' + created.id, {
          method: 'DELETE',
          body: { version: 2 },
        })
      ).status
    ).toBe(409);
    expect(
      (
        await fixture.request('/alert-rules/' + created.id, {
          method: 'DELETE',
          body: { version: 1 },
        })
      ).status
    ).toBe(204);
    expect((await fixture.request('/alert-rules/' + created.id)).status).toBe(
      404
    );
    expect(await data(fixture.request('/alerts/' + alert.id))).toMatchObject({
      ruleId: null,
      status: 'resolved',
      ruleName: 'Hot bearing',
      metric: 'temperature',
    });
  });

  it('reports active alert counts in the account summary', async () => {
    const value = await asset();
    await rule(value.id, { severity: 'critical' });
    await rule(value.id, { name: 'Warm', threshold: 60 });
    await ingest(value.id, [[0, { temperature: 100 }]]);
    const warm = (await alerts('?severity=warning')).items[0];
    await patch(warm.id, 'acknowledged', 1);
    const summary = await data(fixture.request('/summary'));
    expect(summary.alerts).toEqual({ open: 1, acknowledged: 1, critical: 1 });
  });
});

describe('integration access and retention', () => {
  async function mint(scopes: string[], assetId?: string) {
    const response = await fixture.request('/auth/tokens', {
      method: 'POST',
      body: {
        name: 'Alerts',
        password: 'Test-only-password-2026',
        scopes,
        expiresInDays: 1,
        ...(assetId ? { assetId } : {}),
      },
    });
    return (await response.json()).data.secret as string;
  }
  function bearer(
    path: string,
    secret: string,
    method = 'GET',
    body?: unknown
  ) {
    return fixture.request(path, {
      cookie: '',
      origin: '',
      method,
      body,
      headers: { Authorization: 'Bearer ' + secret },
    });
  }

  it('requires alert scopes and lets asset-bound collectors trigger rules', async () => {
    const value = await asset();
    await rule(value.id);
    const reader = await mint(['alerts:read']);
    expect((await bearer('/alerts', reader)).status).toBe(200);
    expect(
      (
        await bearer('/alert-rules', reader, 'POST', {
          assetId: value.id,
          name: 'x',
          metric: 'm',
          operator: 'gt',
          threshold: 1,
        })
      ).status
    ).toBe(403);
    const collector = await mint(['telemetry:write'], value.id);
    expect(
      (
        await bearer('/assets/' + value.id + '/telemetry', collector, 'POST', {
          samples: [{ recordedAt: at(0), readings: { temperature: 99 } }],
        })
      ).status
    ).toBe(201);
    expect((await bearer('/alerts', collector)).status).toBe(403);
    expect((await bearer('/alerts', reader)).status).toBe(200);
    expect((await alerts()).total).toBe(1);
  });

  it('prunes resolved alerts only after the retention window', async () => {
    const value = await asset();
    await rule(value.id);
    await ingest(value.id, [[0, { temperature: 100 }]]);
    const first = (await alerts()).items[0];
    await fixture.request('/alerts/' + first.id, {
      method: 'PATCH',
      body: { status: 'resolved', version: 1 },
    });
    await rule(value.id, { name: 'Still active', threshold: 10 });
    await ingest(value.id, [[0, { temperature: 100 }]]);
    expect(
      pruneDatabase(fixture.db, fixture.now() + 10 * 86400000, 90)
        .resolvedAlerts
    ).toBe(0);
    expect(
      pruneDatabase(fixture.db, fixture.now() + 91 * 86400000, 90)
        .resolvedAlerts
    ).toBe(1);
    // Both rules breached again after the first resolution; only resolved history is pruned.
    expect(fixture.db.prepare('SELECT status FROM alerts').all()).toEqual([
      { status: 'open' },
      { status: 'open' },
    ]);
  });

  it('recycles the oldest resolved alert when the history limit is reached', async () => {
    const value = await asset();
    const created = await rule(value.id);
    const stamp = new Date(fixture.now()).toISOString();
    const oldest = randomUUID();
    transaction(fixture.db, () => {
      for (let index = 0; index < RESOLVED_ALERT_LIMIT; index += 1)
        fixture.db
          .prepare(
            "INSERT INTO alerts VALUES (?, ?, NULL, ?, NULL, 'Old', 'temperature', 'gt', 80, 'warning', 'resolved', 90, 90, 90, 1, ?, ?, NULL, NULL, ?, 1, ?, ?)"
          )
          .run(
            index === RESOLVED_ALERT_LIMIT - 1 ? oldest : randomUUID(),
            fixture.alice.id,
            value.id,
            stamp,
            stamp,
            new Date(fixture.now() - index).toISOString(),
            stamp,
            stamp
          );
    });
    await ingest(value.id, [[0, { temperature: 100 }]]);
    expect(
      Number(
        fixture.db
          .prepare(
            "SELECT count(*) AS total FROM alerts WHERE status = 'resolved'"
          )
          .get()!.total
      )
    ).toBe(RESOLVED_ALERT_LIMIT - 1);
    expect((await fixture.request('/alerts/' + oldest)).status).toBe(404);
    expect((await alerts('?status=open')).items[0].ruleId).toBe(created.id);
  });
});
