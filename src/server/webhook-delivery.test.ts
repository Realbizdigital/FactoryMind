// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { pruneDatabase } from './database';
import {
  dispatchWebhooks,
  scheduleWebhookDispatch,
  WEBHOOK_BACKOFF_MS,
  WEBHOOK_DISABLE_AFTER,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_QUEUE_LIMIT,
} from './operations';
import {
  create,
  data,
  deliveries,
  fixture,
  openAlert,
  PASSWORD,
  reconfigureDispatch,
  respondWith,
  send,
  sent,
  setupWebhookFixture,
} from './webhooks.fixtures';

setupWebhookFixture();

describe('webhook delivery', () => {
  it('retries with backoff, then fails and disables a webhook that keeps failing', async () => {
    const { webhook } = await create();
    respondWith(async () => ({ status: 500 }));
    await openAlert();
    let now = fixture.now();
    expect(await dispatchWebhooks(fixture.db, now)).toBe(1);
    let [item] = await deliveries(webhook.id);
    expect(item).toMatchObject({
      status: 'pending',
      attempts: 1,
      responseStatus: 500,
      error: 'The endpoint answered HTTP 500.',
      nextAttemptAt: new Date(now + WEBHOOK_BACKOFF_MS[0]).toISOString(),
    });
    expect(await dispatchWebhooks(fixture.db, now + 59000)).toBe(0);
    respondWith(async () => {
      throw new Error('connect ECONNREFUSED');
    });
    for (let attempt = 2; attempt <= WEBHOOK_MAX_ATTEMPTS; attempt += 1) {
      now += WEBHOOK_BACKOFF_MS[attempt - 2];
      expect(
        await dispatchWebhooks(fixture.db, now),
        'attempt ' + attempt
      ).toBe(1);
    }
    [item] = await deliveries(webhook.id);
    expect(item).toMatchObject({
      status: 'failed',
      attempts: WEBHOOK_MAX_ATTEMPTS,
      error: 'connect ECONNREFUSED',
      nextAttemptAt: null,
    });
    expect(
      await data(fixture.request('/account/webhooks/' + webhook.id))
    ).toMatchObject({ failureStreak: 1, lastStatus: 'failed', enabled: true });
    // One more exhausted delivery at the threshold disables the webhook.
    fixture.db
      .prepare('UPDATE webhooks SET failure_streak = ? WHERE id = ?')
      .run(WEBHOOK_DISABLE_AFTER - 1, webhook.id);
    fixture.db
      .prepare(
        "UPDATE webhook_deliveries SET status = 'pending', next_attempt_ms = ?, attempts = ?, completed_at = NULL WHERE id = ?"
      )
      .run(now, WEBHOOK_MAX_ATTEMPTS - 1, item.id);
    await dispatchWebhooks(fixture.db, now);
    const hook = await data(fixture.request('/account/webhooks/' + webhook.id));
    expect(hook).toMatchObject({
      enabled: false,
      failureStreak: WEBHOOK_DISABLE_AFTER,
    });
    expect(
      (await data(fixture.request('/audit?limit=10'))).items.some(
        (entry: { event: string }) => entry.event === 'webhook.disabled'
      )
    ).toBe(true);
    // Disabled webhooks receive nothing new; re-enabling resets the streak.
    await openAlert();
    expect(await deliveries(webhook.id, '?status=pending')).toEqual([]);
    const enabled = await data(
      send(
        '/account/webhooks/' + webhook.id,
        { enabled: true, version: hook.version },
        'PATCH'
      )
    );
    expect(enabled).toMatchObject({ enabled: true, failureStreak: 0 });
  });

  it('sends test events now, redelivers finished ones and abandons the queue on disable', async () => {
    const { webhook } = await create();
    const path = '/account/webhooks/' + webhook.id;
    const tested = await data(send(path + '/test'));
    expect(tested).toMatchObject({
      event: 'webhook.test',
      status: 'delivered',
      attempts: 1,
      payload: { data: { message: 'FactoryMind test event.' } },
    });
    expect(sent[0].headers['X-FactoryMind-Event']).toBe('webhook.test');
    const again = await data(send(`${path}/deliveries/${tested.id}/redeliver`));
    expect(again).toMatchObject({ event: 'webhook.test', status: 'pending' });
    expect(again.id).not.toBe(tested.id);
    const pendingAgain = await send(`${path}/deliveries/${again.id}/redeliver`);
    expect(pendingAgain.status).toBe(409);
    expect((await pendingAgain.json()).error.code).toBe('DELIVERY_PENDING');
    expect(
      (await send(`${path}/deliveries/${crypto.randomUUID()}/redeliver`)).status
    ).toBe(404);
    const disabled = await data(
      send(path, { enabled: false, version: 1 }, 'PATCH')
    );
    expect(disabled.pending).toBe(0);
    const [abandoned] = await deliveries(webhook.id);
    expect(abandoned).toMatchObject({
      id: again.id,
      status: 'failed',
      error: 'The webhook was disabled.',
    });
    for (const target of [
      path + '/test',
      `${path}/deliveries/${tested.id}/redeliver`,
    ]) {
      const response = await send(target);
      expect(response.status).toBe(409);
      expect((await response.json()).error.code).toBe('WEBHOOK_DISABLED');
    }
    expect((await fixture.request(path + '/deliveries?limit=500')).status).toBe(
      400
    );
  });

  it('gives every webhook a turn in each batch', async () => {
    const { webhook: busy } = await create();
    const other = await data(
      fixture.request('/account/webhooks', {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body: {
          name: 'Bob',
          url: 'https://bob.example.com/hook',
          events: ['alert.opened'],
          password: PASSWORD,
        },
      })
    );
    const insert = fixture.db.prepare(
      "INSERT INTO webhook_deliveries (id, user_id, webhook_id, event, payload_json, status, attempts, next_attempt_ms, created_at) VALUES (?, ?, ?, 'alert.opened', '{}', 'pending', 0, ?, ?)"
    );
    for (let index = 0; index < 30; index += 1)
      insert.run(
        crypto.randomUUID(),
        fixture.alice.id,
        busy.id,
        fixture.now() - 1000 - index,
        new Date(fixture.now() - 1000).toISOString()
      );
    insert.run(
      crypto.randomUUID(),
      fixture.bob.id,
      other.webhook.id,
      fixture.now(),
      new Date(fixture.now()).toISOString()
    );
    expect(await dispatchWebhooks(fixture.db, fixture.now())).toBe(3);
    expect(sent.map((request) => new URL(request.url).hostname).sort()).toEqual(
      ['bob.example.com', 'hooks.example.com', 'hooks.example.com']
    );
  });

  it('counts each exhausted delivery once and never re-disables a webhook', async () => {
    const { webhook } = await create();
    respondWith(async () => ({ status: 503 }));
    fixture.db
      .prepare('UPDATE webhooks SET failure_streak = ? WHERE id = ?')
      .run(WEBHOOK_DISABLE_AFTER - 1, webhook.id);
    const insert = fixture.db.prepare(
      "INSERT INTO webhook_deliveries (id, user_id, webhook_id, event, payload_json, status, attempts, next_attempt_ms, created_at) VALUES (?, ?, ?, 'alert.opened', '{}', 'pending', ?, ?, ?)"
    );
    for (let index = 0; index < 2; index += 1)
      insert.run(
        crypto.randomUUID(),
        fixture.alice.id,
        webhook.id,
        WEBHOOK_MAX_ATTEMPTS - 1,
        fixture.now(),
        new Date(fixture.now()).toISOString()
      );
    // Both final attempts fail in one batch; only one disables the webhook.
    await dispatchWebhooks(fixture.db, fixture.now());
    const hook = await data(fixture.request('/account/webhooks/' + webhook.id));
    expect(hook).toMatchObject({ enabled: false, version: 2 });
    const disabled = (
      await data(fixture.request('/audit?limit=20'))
    ).items.filter(
      (item: { event: string }) => item.event === 'webhook.disabled'
    );
    expect(disabled).toHaveLength(1);
    // The owner disables the webhook while a final attempt is in flight.
    await data(
      send(
        '/account/webhooks/' + webhook.id,
        { enabled: true, version: 2 },
        'PATCH'
      )
    );
    insert.run(
      crypto.randomUUID(),
      fixture.alice.id,
      webhook.id,
      WEBHOOK_MAX_ATTEMPTS - 1,
      fixture.now(),
      new Date(fixture.now()).toISOString()
    );
    let release: (value: { status: number }) => void = () => {};
    respondWith(() => new Promise((resolve) => (release = resolve)));
    const inFlight = dispatchWebhooks(fixture.db, fixture.now());
    await vi.waitFor(() => expect(sent.length).toBe(3));
    const owner = await data(
      send(
        '/account/webhooks/' + webhook.id,
        { enabled: false, version: 3 },
        'PATCH'
      )
    );
    release({ status: 500 });
    await inFlight;
    expect(
      await data(fixture.request('/account/webhooks/' + webhook.id))
    ).toMatchObject({ version: owner.version, failureStreak: 0 });
    // The owner's next edit still uses the version they saw.
    expect(
      (
        await send(
          '/account/webhooks/' + webhook.id,
          { name: 'Still mine', version: owner.version },
          'PATCH'
        )
      ).status
    ).toBe(200);
  });

  it('limits redeliveries separately from test sends', async () => {
    const { webhook } = await create();
    const path = '/account/webhooks/' + webhook.id;
    const tested = await data(send(path + '/test'));
    let last = 0;
    for (let index = 0; index < 31; index += 1) {
      const response = await send(`${path}/deliveries/${tested.id}/redeliver`);
      last = response.status;
      if (response.status === 201)
        await dispatchWebhooks(fixture.db, fixture.now());
    }
    expect(last).toBe(429);
  });

  it('caps the pending queue and prunes finished deliveries', async () => {
    const { webhook } = await create();
    const insert = fixture.db.prepare(
      "INSERT INTO webhook_deliveries (id, user_id, webhook_id, event, payload_json, status, attempts, next_attempt_ms, created_at) VALUES (?, ?, ?, 'alert.opened', '{}', 'pending', 0, ?, ?)"
    );
    for (let index = 0; index < WEBHOOK_QUEUE_LIMIT; index += 1)
      insert.run(
        crypto.randomUUID(),
        fixture.alice.id,
        webhook.id,
        fixture.now() + 3600000,
        new Date(fixture.now()).toISOString()
      );
    await openAlert();
    const [latest] = await deliveries(webhook.id, '?status=failed');
    expect(latest).toMatchObject({
      event: 'alert.opened',
      error: 'The delivery queue for this webhook is full.',
    });
    fixture.db
      .prepare(
        "UPDATE webhook_deliveries SET created_at = '2025-01-01T00:00:00.000Z' WHERE status = 'failed'"
      )
      .run();
    expect(pruneDatabase(fixture.db, fixture.now()).webhookDeliveries).toBe(1);
    expect(
      Number(
        fixture.db
          .prepare('SELECT count(*) AS total FROM webhook_deliveries')
          .get()!.total
      )
    ).toBe(WEBHOOK_QUEUE_LIMIT);
  });

  it('never attributes background audit entries to the request that woke the dispatcher', async () => {
    const { webhook: mine } = await create(['work_order.created']);
    const theirs = await data(
      fixture.request('/account/webhooks', {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body: {
          name: 'Bob',
          url: 'https://bob.example.com/hook',
          events: ['alert.opened'],
          password: PASSWORD,
        },
      })
    );
    fixture.db
      .prepare('UPDATE webhooks SET failure_streak = ? WHERE id = ?')
      .run(WEBHOOK_DISABLE_AFTER - 1, theirs.webhook.id);
    fixture.db
      .prepare(
        "INSERT INTO webhook_deliveries (id, user_id, webhook_id, event, payload_json, status, attempts, next_attempt_ms, created_at) VALUES (?, ?, ?, 'alert.opened', '{}', 'pending', ?, 0, ?)"
      )
      .run(
        crypto.randomUUID(),
        fixture.bob.id,
        theirs.webhook.id,
        WEBHOOK_MAX_ATTEMPTS - 1,
        new Date(fixture.now()).toISOString()
      );
    reconfigureDispatch({
      automatic: true,
      transport: async () => ({ status: 500 }),
    });
    // Alice's request queues her own event and wakes the shared dispatcher.
    await data(send('/work-orders', { title: 'Wake the dispatcher' }));
    await vi.waitFor(async () =>
      expect(
        (
          await data(
            fixture.request('/account/webhooks/' + theirs.webhook.id, {
              cookie: fixture.bob.cookie,
            })
          )
        ).enabled
      ).toBe(false)
    );
    const disabled = (
      await data(
        fixture.request('/audit?limit=20', { cookie: fixture.bob.cookie })
      )
    ).items.find(
      (item: { event: string }) => item.event === 'webhook.disabled'
    );
    expect(disabled).toMatchObject({ actorId: null, actorName: null });
    expect(mine.id).toBeTruthy();
  });

  it('delivers automatically in the background once enabled', async () => {
    const { webhook } = await create();
    let delivered: () => void = () => {};
    const done = new Promise<void>((resolve) => (delivered = resolve));
    reconfigureDispatch({
      automatic: true,
      transport: async (request) => {
        sent.push(request);
        delivered();
        return { status: 200 };
      },
    });
    await openAlert();
    await done;
    await vi.waitFor(async () =>
      expect((await deliveries(webhook.id))[0].status).toBe('delivered')
    );
    // Calling again with nothing due is harmless.
    scheduleWebhookDispatch(fixture.db);
    await new Promise((resolve) => setImmediate(resolve));
    expect(sent).toHaveLength(1);
  });
});
