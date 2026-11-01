// @vitest-environment node
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { alertHelpers } from '@/test/alert-helpers';
import { pruneDatabase } from './database';
import {
  configureWebhookDispatch,
  dispatchWebhooks,
  scheduleWebhookDispatch,
  WEBHOOK_BACKOFF_MS,
  WEBHOOK_DISABLE_AFTER,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_QUEUE_LIMIT,
} from './operations';
import type { WebhookRequest } from './webhook-transport';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
let sent: WebhookRequest[];
let reply: (request: WebhookRequest) => Promise<{ status: number }>;
let restore: () => void;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  sent = [];
  reply = async () => ({ status: 204 });
  restore = configureWebhookDispatch({
    automatic: false,
    transport: (request) => {
      sent.push(request);
      return reply(request);
    },
  });
});
afterEach(() => {
  restore();
  fixture.db.close();
  vi.restoreAllMocks();
});
const { asset, rule, ingest } = alertHelpers(() => fixture);
const PASSWORD = 'Test-only-password-2026';
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
const send = (path: string, body?: unknown, method = 'POST') =>
  fixture.request(path, { method, ...(body === undefined ? {} : { body }) });
const create = (events: string[] = ['alert.opened'], extra = {}) =>
  data(
    send('/account/webhooks', {
      name: 'Ops channel',
      url: 'https://hooks.example.com/factorymind',
      events,
      password: PASSWORD,
      ...extra,
    })
  );
const deliveries = async (id: string, query = '') =>
  (await data(fixture.request(`/account/webhooks/${id}/deliveries${query}`)))
    .items;
/** Open an alert on a fresh asset. */
async function openAlert() {
  const machine = await asset();
  await rule(machine.id);
  expect((await ingest(machine.id, [[0, { temperature: 95 }]])).status).toBe(
    201
  );
  return machine;
}
const verify = (secret: string, request: WebhookRequest) => {
  const [t, v1] = request.headers['X-FactoryMind-Signature']
    .split(',')
    .map((part) => part.split('=')[1]);
  return (
    createHmac('sha256', secret)
      .update(`${t}.${request.body}`)
      .digest('hex') === v1
  );
};

describe('webhook management', () => {
  it('creates a webhook, shows its secret once and validates the target', async () => {
    const created = await create(['alert.opened', 'alert.resolved']);
    expect(created.secret).toMatch(/^whsec_[\w-]{43}$/);
    expect(created.webhook).toMatchObject({
      name: 'Ops channel',
      url: 'https://hooks.example.com/factorymind',
      events: ['alert.opened', 'alert.resolved'],
      enabled: true,
      secretPrefix: created.secret.slice(0, 12),
      failureStreak: 0,
      lastStatus: null,
      pending: 0,
      version: 1,
    });
    const listed = await data(fixture.request('/account/webhooks'));
    expect(JSON.stringify(listed)).not.toContain(created.secret);
    for (const [url, message] of [
      ['http://hooks.example.com/x', 'Webhook URLs must use https://.'],
      ['https://user:pw@hooks.example.com/x', 'cannot contain credentials'],
      ['https://127.0.0.1/x', 'public internet address'],
      ['https://[::1]/x', 'public internet address'],
      ['https://10.1.2.3/x', 'public internet address'],
      ['https://169.254.169.254/latest', 'public internet address'],
      ['https://printer.local/x', 'public internet address'],
      ['https://localhost/x', 'public internet address'],
      ['https://buildserver/x', 'fully qualified host name'],
      ['https://hooks.example.com:22/x', 'port 443'],
      ['not a url', 'absolute https:// URL'],
    ]) {
      const response = await send('/account/webhooks', {
        name: 'Bad',
        url,
        events: ['alert.opened'],
        password: PASSWORD,
      });
      expect(response.status, url).toBe(400);
      expect(JSON.stringify(await response.json()), url).toContain(message);
    }
    expect(
      (
        await send('/account/webhooks', {
          name: 'Port',
          url: 'https://hooks.example.com:8443/x',
          events: ['alert.opened'],
          password: PASSWORD,
        })
      ).status
    ).toBe(201);
    const wrong = await send('/account/webhooks', {
      name: 'Wrong',
      url: 'https://hooks.example.com/x',
      events: ['alert.opened'],
      password: 'not-the-password',
    });
    expect(wrong.status).toBe(401);
    for (const events of [[], ['alert.opened', 'alert.opened'], ['nope']])
      expect(
        (
          await send('/account/webhooks', {
            name: 'Events',
            url: 'https://hooks.example.com/x',
            events,
            password: PASSWORD,
          })
        ).status
      ).toBe(400);
  });

  it('requires the password to retarget, rotates secrets and deletes', async () => {
    const { webhook, secret } = await create();
    const path = '/account/webhooks/' + webhook.id;
    expect(
      (
        await send(
          path,
          { url: 'https://other.example.com/hook', version: 1 },
          'PATCH'
        )
      ).status
    ).toBe(400);
    const moved = await data(
      send(
        path,
        {
          url: 'https://other.example.com/hook',
          password: PASSWORD,
          version: 1,
        },
        'PATCH'
      )
    );
    expect(moved).toMatchObject({
      url: 'https://other.example.com/hook',
      version: 2,
    });
    const renamed = await data(
      send(path, { name: 'Renamed', version: 2 }, 'PATCH')
    );
    expect(renamed.name).toBe('Renamed');
    expect(
      (await send(path, { name: 'Stale', version: 1 }, 'PATCH')).status
    ).toBe(409);
    expect(
      (
        await send(path + '/rotate-secret', {
          password: 'wrong-password',
          version: 3,
        })
      ).status
    ).toBe(401);
    const rotated = await data(
      send(path + '/rotate-secret', { password: PASSWORD, version: 3 })
    );
    expect(rotated.secret).not.toBe(secret);
    expect(rotated.webhook.secretPrefix).toBe(rotated.secret.slice(0, 12));
    await data(send(path, { version: 4 }, 'DELETE'));
    expect((await fixture.request(path)).status).toBe(404);
    const events = (await data(fixture.request('/audit?limit=20'))).items.map(
      (item: { event: string }) => item.event
    );
    expect(events).toEqual(
      expect.arrayContaining([
        'webhook.created',
        'webhook.updated',
        'webhook.secret_rotated',
        'webhook.deleted',
      ])
    );
  });

  it('isolates accounts, refuses API tokens and caps the number of webhooks', async () => {
    const { webhook } = await create();
    expect(
      (
        await fixture.request('/account/webhooks/' + webhook.id, {
          cookie: fixture.bob.cookie,
        })
      ).status
    ).toBe(404);
    expect(
      (
        await data(
          fixture.request('/account/webhooks', { cookie: fixture.bob.cookie })
        )
      ).items
    ).toEqual([]);
    const minted = await data(
      send('/auth/tokens', {
        name: 'Reader',
        password: PASSWORD,
        scopes: ['alerts:read'],
        expiresInDays: 1,
      })
    );
    const response = await fixture.request('/account/webhooks', {
      cookie: '',
      origin: '',
      headers: { Authorization: 'Bearer ' + minted.secret },
    });
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe('SESSION_REQUIRED');
    for (let index = 1; index < 10; index += 1)
      fixture.db
        .prepare(
          "INSERT INTO webhooks (id, user_id, name, url, secret, events_json, enabled, version, created_at, updated_at) VALUES (?, ?, 'Filler', 'https://hooks.example.com/x', 'whsec_x', '[\"alert.opened\"]', 1, 1, '2026-01-01', '2026-01-01')"
        )
        .run(crypto.randomUUID(), fixture.alice.id);
    const full = await send('/account/webhooks', {
      name: 'Eleventh',
      url: 'https://hooks.example.com/x',
      events: ['alert.opened'],
      password: PASSWORD,
    });
    expect(full.status).toBe(409);
    expect((await full.json()).error.code).toBe('WEBHOOK_LIMIT');
  });
});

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

  it('retries with backoff, then fails and disables a webhook that keeps failing', async () => {
    const { webhook } = await create();
    reply = async () => ({ status: 500 });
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
    reply = async () => {
      throw new Error('connect ECONNREFUSED');
    };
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
    reply = async () => ({ status: 503 });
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
    reply = () => new Promise((resolve) => (release = resolve));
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
    restore();
    restore = configureWebhookDispatch({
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
    restore();
    restore = configureWebhookDispatch({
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
