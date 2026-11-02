// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { dispatchWebhooks } from './operations';
import {
  asset,
  create,
  data,
  deliveries,
  fixture,
  openAlert,
  send,
  sent,
  setupWebhookFixture,
  verify,
} from './webhooks.fixtures';

setupWebhookFixture();

describe('webhook delivery', () => {
  it('queues subscribed events in the same transaction and signs each delivery', async () => {
    const { webhook, secret } = await create([
      'alert.opened',
      'alert.acknowledged',
    ]);
    // Bob's events never reach Alice's webhook.
    const foreign = await asset(fixture.bob.cookie);
    await fixture.request('/alert-rules', {
      method: 'POST',
      cookie: fixture.bob.cookie,
      body: {
        assetId: foreign.id,
        name: 'Foreign',
        metric: 'temperature',
        operator: 'gt',
        threshold: 1,
      },
    });
    await fixture.request('/assets/' + foreign.id + '/telemetry', {
      method: 'POST',
      cookie: fixture.bob.cookie,
      body: {
        samples: [
          {
            recordedAt: new Date(fixture.now()).toISOString(),
            readings: { temperature: 5 },
          },
        ],
      },
    });
    await openAlert();
    const queued = await deliveries(webhook.id);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      event: 'alert.opened',
      status: 'pending',
      attempts: 0,
      payload: {
        event: 'alert.opened',
        data: { alert: { status: 'open', lastValue: 95 } },
      },
    });
    expect(queued[0].payload.id).toBe(queued[0].id);
    expect(await dispatchWebhooks(fixture.db, fixture.now())).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('https://hooks.example.com/factorymind');
    expect(sent[0].headers).toMatchObject({
      'Content-Type': 'application/json',
      'X-FactoryMind-Event': 'alert.opened',
      'X-FactoryMind-Delivery': queued[0].id,
    });
    expect(
      sent[0].headers['X-FactoryMind-Signature'].startsWith(
        `t=${Math.floor(fixture.now() / 1000)},v1=`
      )
    ).toBe(true);
    expect(verify(secret, sent[0])).toBe(true);
    expect(verify('whsec_wrong', sent[0])).toBe(false);
    const [done] = await deliveries(webhook.id);
    expect(done).toMatchObject({
      status: 'delivered',
      attempts: 1,
      responseStatus: 204,
      error: null,
      nextAttemptAt: null,
    });
    expect(
      await data(fixture.request('/account/webhooks/' + webhook.id))
    ).toMatchObject({ lastStatus: 'delivered', pending: 0 });
    // Unsubscribed events (resolution) queue nothing; subscribed ones do.
    const alert = (await data(fixture.request('/alerts'))).items[0];
    await data(
      send(
        '/alerts/' + alert.id,
        { status: 'acknowledged', version: 1 },
        'PATCH'
      )
    );
    await data(
      send('/alerts/' + alert.id, { status: 'resolved', version: 2 }, 'PATCH')
    );
    expect(
      (await deliveries(webhook.id)).map(
        (item: { event: string }) => item.event
      )
    ).toEqual(['alert.acknowledged', 'alert.opened']);
  });

  it('publishes work-order completion and reorder-point crossings, not rolled-back changes', async () => {
    const { webhook } = await create([
      'work_order.created',
      'work_order.completed',
      'part.reorder_needed',
    ]);
    const order = await data(send('/work-orders', { title: 'Swap filter' }));
    await data(
      send('/work-orders/' + order.id + '/checklist', {
        description: 'Bleed pressure',
      })
    );
    await data(
      send(
        '/work-orders/' + order.id,
        { status: 'in_progress', version: 1 },
        'PATCH'
      )
    );
    // Blocked by the checklist: the failed transaction queues nothing.
    expect(
      (
        await send(
          '/work-orders/' + order.id,
          { status: 'completed', version: 2 },
          'PATCH'
        )
      ).status
    ).toBe(409);
    const step = (
      await data(fixture.request('/work-orders/' + order.id + '/checklist'))
    ).items[0];
    await data(
      send(
        '/work-orders/' + order.id + '/checklist/' + step.id,
        { done: true },
        'PATCH'
      )
    );
    await data(
      send(
        '/work-orders/' + order.id,
        { status: 'completed', version: 2 },
        'PATCH'
      )
    );
    const part = await data(
      send('/parts', {
        sku: 'FLT-1',
        name: 'Filter',
        initialQuantity: 5,
        unitCost: 3,
        reorderPoint: 2,
      })
    );
    const issue = (quantity: number) =>
      data(
        send('/parts/' + part.id + '/transactions', {
          kind: 'adjust',
          quantity: -quantity,
          note: 'Count',
        })
      );
    await issue(2); // 3 left: above the point
    await issue(1); // 2 left: crosses
    await issue(1); // 1 left: already below, no repeat
    const events = (await deliveries(webhook.id))
      .map((item: { event: string }) => item.event)
      .reverse();
    expect(events).toEqual([
      'work_order.created',
      'work_order.completed',
      'part.reorder_needed',
    ]);
    const [reorder] = await deliveries(webhook.id, '?limit=1');
    expect(reorder.payload.data.part).toMatchObject({
      sku: 'FLT-1',
      onHand: 2,
      belowReorderPoint: true,
    });
    const completed = (await deliveries(webhook.id))[1];
    expect(completed.payload.data.workOrder).toMatchObject({
      id: order.id,
      status: 'completed',
    });
  });
});
