// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import {
  digest,
  hashPassword,
  readSessionToken,
  SESSION_COOKIE,
  sessionCookie,
  verifyPassword,
} from './security';
import { userByToken } from './auth';
let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
describe('authentication and sessions', () => {
  it('requires invitation and strong bounded registration input', async () => {
    const base = {
      email: 'new@example.test',
      name: 'New user',
      password: 'A-new-test-password-2026',
      registrationToken: 'incorrect',
    };
    expect(
      (
        await fixture.request('/auth/register', {
          method: 'POST',
          body: base,
          cookie: '',
        })
      ).status
    ).toBe(403);
    expect(
      (
        await fixture.request('/auth/register', {
          method: 'POST',
          body: { ...base, password: 'weak' },
          cookie: '',
        })
      ).status
    ).toBe(400);
    const response = await fixture.request('/auth/register', {
      method: 'POST',
      body: {
        ...base,
        email: ' NEW@example.test ',
        registrationToken: fixture.config.registrationToken,
      },
      cookie: '',
    });
    expect(response.status).toBe(201);
    const json = await response.json();
    expect(json.data.user.email).toBe('new@example.test');
    expect(JSON.stringify(json)).not.toContain(base.password);
    const row = fixture.db
      .prepare('SELECT password_hash FROM users WHERE email = ?')
      .get('new@example.test');
    expect(String(row!.password_hash)).toMatch(/^scrypt-v1:/);
    expect(row!.password_hash).not.toContain(base.password);
  });
  it('logs in with an HttpOnly cookie and stores only its digest', async () => {
    const response = await fixture.request('/auth/login', {
      method: 'POST',
      cookie: '',
      body: { email: fixture.alice.email, password: 'Test-only-password-2026' },
    });
    expect(response.status).toBe(200);
    const cookie = response.headers.get('Set-Cookie')!;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    const token = cookie.split(';')[0].split('=')[1];
    expect(
      fixture.db
        .prepare('SELECT token_hash FROM sessions WHERE token_hash = ?')
        .get(token)
    ).toBeUndefined();
    expect(
      fixture.db
        .prepare('SELECT token_hash FROM sessions WHERE token_hash = ?')
        .get(digest(token))
    ).toBeDefined();
    const me = await fixture.request('/auth/me', {
      cookie: cookie.split(';')[0],
    });
    expect((await me.json()).data.user.id).toBe(fixture.alice.id);
  });
  it('uses the same generic failure for unknown accounts and wrong passwords', async () => {
    const first = await fixture.request('/auth/login', {
      method: 'POST',
      cookie: '',
      body: { email: fixture.alice.email, password: 'incorrect' },
    });
    const second = await fixture.request('/auth/login', {
      method: 'POST',
      cookie: '',
      body: { email: 'missing@example.test', password: 'incorrect' },
    });
    expect(first.status).toBe(401);
    expect((await first.json()).error).toEqual((await second.json()).error);
  });
  it('revokes the current session on logout and all sessions on logout-all', async () => {
    await fixture.request('/auth/logout', { method: 'POST' });
    expect(
      userByToken(fixture.db, fixture.alice.token, fixture.now())
    ).toBeNull();
    expect((await fixture.request('/reports')).status).toBe(401);
    const response = await fixture.request('/auth/login', {
      method: 'POST',
      cookie: '',
      body: { email: fixture.bob.email, password: 'Test-only-password-2026' },
    });
    const extraCookie = response.headers.get('Set-Cookie')!.split(';')[0];
    await fixture.request('/auth/logout-all', {
      method: 'POST',
      cookie: fixture.bob.cookie,
    });
    expect(
      (await fixture.request('/reports', { cookie: extraCookie })).status
    ).toBe(401);
  });
  it('expires sessions using the server clock', async () => {
    fixture.advance(28800001);
    expect((await fixture.request('/reports')).status).toBe(401);
    expect(
      (await (await fixture.request('/auth/me')).json()).data.user
    ).toBeNull();
  });
  it('changes password only with proof of the current password and revokes sessions', async () => {
    const wrong = await fixture.request('/auth/password', {
      method: 'POST',
      body: {
        currentPassword: 'incorrect',
        newPassword: 'Replacement-password-2026',
      },
    });
    expect(wrong.status).toBe(401);
    const response = await fixture.request('/auth/password', {
      method: 'POST',
      body: {
        currentPassword: 'Test-only-password-2026',
        newPassword: 'Replacement-password-2026',
      },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('Set-Cookie')).toContain('Max-Age=0');
    expect(
      userByToken(fixture.db, fixture.alice.token, fixture.now())
    ).toBeNull();
    expect(
      (
        await fixture.request('/auth/login', {
          method: 'POST',
          cookie: '',
          body: {
            email: fixture.alice.email,
            password: 'Replacement-password-2026',
          },
        })
      ).status
    ).toBe(200);
  });
  it('throttles repeated login attempts across requests', async () => {
    for (let index = 0; index < 10; index++)
      await fixture.request('/auth/login', {
        method: 'POST',
        cookie: '',
        body: { email: 'unknown@example.test', password: 'bad' },
      });
    const response = await fixture.request('/auth/login', {
      method: 'POST',
      cookie: '',
      body: { email: 'unknown@example.test', password: 'bad' },
    });
    expect(response.status).toBe(429);
    expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
  });
  it('returns a private cache policy and rejects cross-origin writes', async () => {
    const response = await fixture.request('/auth/logout', {
      method: 'POST',
      origin: 'https://attacker.test',
    });
    expect(response.status).toBe(403);
    expect(
      userByToken(fixture.db, fixture.alice.token, fixture.now())
    ).not.toBeNull();
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('X-Request-ID')).toMatch(/^[a-f0-9-]{36}$/);
  });
});
describe('password and cookie primitives', () => {
  it('salts password hashes and verifies without exposing passwords', async () => {
    const a = await hashPassword('Different-test-password');
    const b = await hashPassword('Different-test-password');
    expect(a).not.toBe(b);
    expect(await verifyPassword('Different-test-password', a)).toBe(true);
    expect(await verifyPassword('wrong', a)).toBe(false);
    expect(await verifyPassword('anything', 'corrupt')).toBe(false);
    expect(
      await verifyPassword('anything', a.replace('scrypt-v1', 'unknown'))
    ).toBe(false);
  });
  it('rejects duplicate and malformed session cookies', () => {
    const request = (cookie: string) =>
      new Request('http://localhost', { headers: { cookie } });
    expect(
      readSessionToken(request(SESSION_COOKIE + '=short'))
    ).toBeUndefined();
    expect(
      readSessionToken(
        request(fixture.alice.cookie + '; ' + fixture.bob.cookie)
      )
    ).toBeUndefined();
    expect(readSessionToken(request(fixture.alice.cookie))).toBe(
      fixture.alice.token
    );
    expect(sessionCookie('token', 10, true)).toContain('; Secure');
  });
});
