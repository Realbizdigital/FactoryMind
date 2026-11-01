// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pruneDatabase, transaction } from './database';
import { RESOLVED_ALERT_LIMIT } from './operations/alerts';
import { backendFixture } from '@/test/backend-fixtures';
import { alertHelpers } from '@/test/alert-helpers';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
const { data, asset, rule, at, ingest, alerts } = alertHelpers(() => fixture);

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

describe('recovery and late samples', () => {
  const HOUR = 3600000;
  it('never lets a late, older breach undo a newer recovery', async () => {
    const value = await asset();
    await rule(value.id);
    await ingest(value.id, [[-3 * HOUR, { temperature: 90 }]]);
    await ingest(value.id, [[-1 * HOUR, { temperature: 70 }]]);
    await ingest(value.id, [[-2 * HOUR, { temperature: 95 }]]);
    expect((await alerts()).items[0]).toMatchObject({
      status: 'open',
      occurrences: 2,
      lastValue: 95,
      peakValue: 95,
      lastSeenAt: at(-2 * HOUR),
      clearedAt: at(-1 * HOUR),
    });
  });

  it('keeps the earliest recovery after the latest breach', async () => {
    const value = await asset();
    await rule(value.id);
    await ingest(value.id, [[-3 * HOUR, { temperature: 90 }]]);
    await ingest(value.id, [[-1 * HOUR, { temperature: 70 }]]);
    await ingest(value.id, [[-2 * HOUR, { temperature: 60 }]]);
    await ingest(value.id, [[-4 * HOUR, { temperature: 50 }]]);
    expect((await alerts()).items[0].clearedAt).toBe(at(-2 * HOUR));
  });

  it('returns an acknowledged alert to open only when it breaches again after recovering', async () => {
    const value = await asset();
    await rule(value.id);
    await ingest(value.id, [[-3 * HOUR, { temperature: 90 }]]);
    const opened = (await alerts()).items[0];
    await fixture.request('/alerts/' + opened.id, {
      method: 'PATCH',
      body: { status: 'acknowledged', version: 1 },
    });
    await ingest(value.id, [[-2.5 * HOUR, { temperature: 91 }]]);
    expect((await alerts()).items[0]).toMatchObject({
      status: 'acknowledged',
      version: 2,
    });
    await ingest(value.id, [[-2 * HOUR, { temperature: 70 }]]);
    await ingest(value.id, [[-1 * HOUR, { temperature: 99 }]]);
    const reopened = (await alerts()).items[0];
    expect(reopened).toMatchObject({
      status: 'open',
      acknowledgedAt: null,
      clearedAt: null,
      version: 3,
      occurrences: 3,
    });
    const events = (await data(fixture.request('/audit'))).items.map(
      (item: { event: string }) => item.event
    );
    expect(events).toContain('alert.reopened');
    expect((await data(fixture.request('/summary'))).alerts.open).toBe(1);
  });
});
