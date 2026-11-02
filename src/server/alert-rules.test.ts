// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transaction } from './database';
import { breaches, describeCondition } from './operations/alert-evaluation';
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
    expect((await stale.json()).error).toMatchObject({
      code: 'VERSION_CONFLICT',
      currentVersion: 2,
    });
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

describe('rule edits and active alerts', () => {
  async function breached() {
    const value = await asset();
    const created = await rule(value.id);
    await ingest(value.id, [[-1000, { temperature: 95 }]]);
    return { value, created, alert: (await alerts()).items[0] };
  }
  const patchRule = (id: string, body: Record<string, unknown>) =>
    data(fixture.request('/alert-rules/' + id, { method: 'PATCH', body }));

  it('resolves the active alert when the condition changes', async () => {
    const { value, created, alert } = await breached();
    await patchRule(created.id, { operator: 'lt', threshold: 10, version: 1 });
    expect(await data(fixture.request('/alerts/' + alert.id))).toMatchObject({
      status: 'resolved',
      version: 2,
      operator: 'gt',
      threshold: 80,
      peakValue: 95,
      occurrences: 1,
    });
    await ingest(value.id, [[0, { temperature: 5 }]]);
    const active = (await alerts('?status=active')).items;
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      operator: 'lt',
      threshold: 10,
      firstValue: 5,
      peakValue: 5,
      occurrences: 1,
    });
    const events = (await data(fixture.request('/audit'))).items;
    expect(
      events.find(
        (item: { event: string; resourceId: string }) =>
          item.event === 'alert.resolved' && item.resourceId === alert.id
      )
    ).toMatchObject({ metadata: { reason: 'rule_changed' } });
  });

  it('keeps the active alert for edits that leave the condition unchanged', async () => {
    const { created, alert } = await breached();
    await patchRule(created.id, {
      name: 'Renamed',
      severity: 'critical',
      threshold: 80,
      enabled: false,
      version: 1,
    });
    expect(await data(fixture.request('/alerts/' + alert.id))).toMatchObject({
      status: 'open',
      version: 1,
    });
  });

  it('records why an alert was resolved when its rule is deleted', async () => {
    const { created, alert } = await breached();
    await fixture.request('/alert-rules/' + created.id, {
      method: 'DELETE',
      body: { version: 1 },
    });
    const events = (await data(fixture.request('/audit'))).items;
    expect(
      events.find(
        (item: { event: string; resourceId: string }) =>
          item.event === 'alert.resolved' && item.resourceId === alert.id
      )
    ).toMatchObject({ metadata: { reason: 'rule_deleted', version: 2 } });
  });
});
