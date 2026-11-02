// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture, reportDraft } from '@/test/backend-fixtures';
import { alertHelpers } from '@/test/alert-helpers';
import { base32Decode, currentStep, totpCode } from './mfa';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
const { data, asset, rule, ingest } = alertHelpers(() => fixture);
const sha256 = (value: string | Uint8Array) =>
  '"' + createHash('sha256').update(value).digest('hex') + '"';
const read = (path: string, tag: string, cookie?: string) =>
  fixture.request(path, { cookie, headers: { 'If-None-Match': tag } });

describe('conditional reads', () => {
  it('tags a read with the SHA-256 of its data and revalidates it with 304', async () => {
    const value = await asset();
    const first = await fixture.request('/assets/' + value.id);
    const body = await first.json();
    const tag = first.headers.get('ETag')!;
    expect(tag).toBe(sha256(JSON.stringify(body.data)));
    expect(first.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(first.headers.get('Vary')).toBe('Authorization, Cookie');
    // The envelope's requestId differs on every response; the tag does not.
    const second = await fixture.request('/assets/' + value.id);
    expect((await second.json()).requestId).not.toBe(body.requestId);
    expect(second.headers.get('ETag')).toBe(tag);

    const unchanged = await read('/assets/' + value.id, tag);
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe('');
    expect(Object.fromEntries(unchanged.headers)).toMatchObject({
      etag: tag,
      'cache-control': 'private, no-cache',
      vary: 'Authorization, Cookie',
      'x-content-type-options': 'nosniff',
    });
    expect(unchanged.headers.get('X-Request-ID')).toMatch(/^[a-f0-9-]{36}$/);
    // Weak comparison: a weakened copy, a list or a wildcard still match.
    for (const header of ['W/' + tag, '"other", ' + tag, '*'])
      expect((await read('/assets/' + value.id, header)).status, header).toBe(
        304
      );
    expect((await read('/assets/' + value.id, '"other"')).status).toBe(200);
  });

  it('changes the tag whenever the data changes, versioned or not', async () => {
    const value = await asset();
    await rule(value.id);
    await ingest(value.id, [[0, { temperature: 100 }]]);
    const [alert] = (await data(fixture.request('/alerts'))).items;
    const before = await fixture.request('/alerts/' + alert.id);
    const tag = before.headers.get('ETag')!;
    // Another breach updates the open alert's readings without a new version.
    fixture.advance(1000);
    await ingest(value.id, [[0, { temperature: 120 }]]);
    const after = await read('/alerts/' + alert.id, tag);
    expect(after.status).toBe(200);
    const changed = (await after.json()).data;
    expect(changed).toMatchObject({ version: alert.version, peakValue: 120 });
    expect(after.headers.get('ETag')).not.toBe(tag);
  });

  it('tags lists and bearer reads the same way', async () => {
    await fixture.request('/reports', { method: 'POST', body: reportDraft });
    const list = await fixture.request('/reports');
    expect(list.headers.get('ETag')).toBe(
      sha256(JSON.stringify((await list.json()).data))
    );

    const minted = await data(
      fixture.request('/auth/tokens', {
        method: 'POST',
        body: {
          name: 'Reader',
          password: 'Test-only-password-2026',
          scopes: ['reports:read'],
          expiresInDays: 1,
        },
      })
    );
    const bearer = await fixture.request('/reports', {
      cookie: '',
      origin: '',
      headers: { Authorization: 'Bearer ' + minted.secret },
    });
    expect(bearer.headers.get('ETag')).toBe(list.headers.get('ETag'));
    expect(bearer.headers.get('Vary')).toBe('Authorization, Cookie');
  });

  it('keeps every file download out of caches, without validators', async () => {
    await fixture.request('/reports', { method: 'POST', body: reportDraft });
    const document = JSON.parse(readFileSync('docs/openapi.json', 'utf8'));
    type Operation = {
      responses: Record<string, { headers?: Record<string, unknown> }>;
    };
    const downloads = Object.entries(
      document.paths as Record<string, { get?: Operation }>
    )
      .filter(
        ([, item]) =>
          item.get?.responses['200'].headers?.['Content-Disposition']
      )
      .map(([path]) => path.replace('/api/v1', ''));
    // Opened as plain links, they would stay in a shared terminal's cache until sign-out.
    expect(downloads.sort()).toEqual([
      '/account/export',
      '/imports/assets/template',
      '/imports/parts/template',
      '/reports/export',
    ]);
    for (const path of downloads)
      for (const tag of [undefined, '*']) {
        const response = await fixture.request(path, {
          headers: tag ? { 'If-None-Match': tag } : {},
        });
        expect(response.status, path).toBe(200);
        expect(response.headers.get('Content-Disposition'), path).toMatch(
          /^attachment; filename="factorymind-[a-z-]+\.(csv|json)"$/
        );
        expect(response.headers.get('Cache-Control'), path).toBe('no-store');
        expect(response.headers.get('ETag'), path).toBeNull();
        expect(response.headers.get('Last-Modified'), path).toBeNull();
        expect((await response.arrayBuffer()).byteLength, path).toBeGreaterThan(
          0
        );
      }
  });

  it('never answers 304 for a record the caller cannot read', async () => {
    const value = await asset();
    const tag = (await fixture.request('/assets/' + value.id)).headers.get(
      'ETag'
    )!;
    for (const header of [tag, '*']) {
      const foreign = await read(
        '/assets/' + value.id,
        header,
        fixture.bob.cookie
      );
      expect(foreign.status).toBe(404);
      expect(foreign.headers.get('ETag')).toBeNull();
      expect(foreign.headers.get('Cache-Control')).toBe('no-store');
    }
    const anonymous = await read('/assets/' + value.id, tag, '');
    expect(anonymous.status).toBe(401);
  });

  it('keeps writes and errors out of caches', async () => {
    const created = await fixture.request('/assets', {
      method: 'POST',
      body: { name: 'Press', equipmentType: 'Press' },
    });
    expect(created.status).toBe(201);
    expect(created.headers.get('ETag')).toBeNull();
    expect(created.headers.get('Cache-Control')).toBe('no-store');
    const invalid = await fixture.request('/assets?limit=0');
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get('ETag')).toBeNull();
    expect(invalid.headers.get('Cache-Control')).toBe('no-store');
    const conditionalWrite = await fixture.request('/assets', {
      method: 'POST',
      body: { name: 'Press', equipmentType: 'Press' },
      headers: { 'If-None-Match': '*' },
    });
    expect(conditionalWrite.status).toBe(400);
    expect((await conditionalWrite.json()).error.code).toBe(
      'INVALID_PRECONDITION'
    );
  });
});

describe('responses that show a secret once', () => {
  const password = 'Test-only-password-2026';
  const post = async (path: string, body: unknown) => {
    const response = await fixture.request(path, { method: 'POST', body });
    expect(response.status, await response.clone().text()).toBeLessThan(300);
    return response;
  };
  const uncached = (response: Response, name: string) => {
    expect(response.headers.get('ETag'), name).toBeNull();
    expect(response.headers.get('Last-Modified'), name).toBeNull();
    expect(response.headers.get('Cache-Control'), name).toBe('no-store');
  };

  it('carries no validators and stays no-store', async () => {
    const token = await post('/auth/tokens', {
      name: 'Collector',
      password,
      scopes: ['telemetry:write'],
      expiresInDays: 1,
    });
    expect((await token.clone().json()).data.secret).toBeTruthy();
    uncached(token, 'API token');

    const hook = await post('/account/webhooks', {
      name: 'Pager',
      url: 'https://hooks.example.com/pager',
      events: ['alert.opened'],
      password,
    });
    const { webhook, secret } = (await hook.clone().json()).data;
    expect(secret).toBeTruthy();
    uncached(hook, 'webhook secret');
    const rotated = await post(
      `/account/webhooks/${webhook.id}/rotate-secret`,
      {
        password,
        version: webhook.version,
      }
    );
    expect((await rotated.clone().json()).data.secret).not.toBe(secret);
    uncached(rotated, 'rotated webhook secret');

    const invitation = await post('/account/team/invitations', {
      role: 'technician',
    });
    expect((await invitation.clone().json()).data.code).toMatch(/^fmi_/);
    uncached(invitation, 'invitation code');

    const setup = await post('/auth/mfa/setup', { password });
    const seed = (await setup.clone().json()).data.secret;
    expect(seed).toBeTruthy();
    uncached(setup, 'two-factor setup');
    const enabled = await post('/auth/mfa/enable', {
      code: totpCode(base32Decode(seed), currentStep(fixture.now())),
    });
    expect((await enabled.clone().json()).data.recoveryCodes).toHaveLength(10);
    uncached(enabled, 'recovery codes');
  });

  it('clears the browser cache at sign-out', async () => {
    const response = await fixture.request('/auth/logout', { method: 'POST' });
    expect(response.status).toBe(200);
    expect(response.headers.get('Clear-Site-Data')).toBe('"cache"');
  });
});
