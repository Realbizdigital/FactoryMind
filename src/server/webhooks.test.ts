// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  create,
  data,
  fixture,
  PASSWORD,
  send,
  setupWebhookFixture,
} from './webhooks.fixtures';

setupWebhookFixture();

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
