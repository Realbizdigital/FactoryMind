// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import {
  base32Decode,
  base32Encode,
  currentStep,
  matchTotp,
  RECOVERY_CODE_COUNT,
  totpCode,
} from './mfa';
import { SESSION_COOKIE } from './security';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
const PASSWORD = 'Test-only-password-2026';
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
const send = (path: string, body?: unknown, options = {}) =>
  fixture.request(path, {
    method: 'POST',
    ...(body === undefined ? {} : { body }),
    ...options,
  });
const code = (secret: string, offsetSteps = 0) =>
  totpCode(base32Decode(secret), currentStep(fixture.now()) + offsetSteps);
const login = (extra: Record<string, string> = {}) =>
  fixture.request('/auth/login', {
    method: 'POST',
    cookie: '',
    headers: { 'user-agent': 'Vitest browser' },
    body: { email: fixture.alice.email, password: PASSWORD, ...extra },
  });
/** Enable two-factor authentication for Alice and return the secret and codes. */
async function enrol() {
  const setup = await data(send('/auth/mfa/setup', { password: PASSWORD }));
  const enabled = await data(
    send('/auth/mfa/enable', { code: code(setup.secret) })
  );
  return {
    secret: setup.secret as string,
    codes: enabled.recoveryCodes as string[],
  };
}

describe('TOTP primitives', () => {
  it('matches the RFC 6238 SHA-1 reference values', () => {
    const secret = Buffer.from('12345678901234567890');
    // RFC 6238 appendix B: T = 59 s and T = 1111111109 s (8 digits there, last 6 here).
    expect(totpCode(secret, Math.floor(59 / 30), 8)).toBe('94287082');
    expect(totpCode(secret, Math.floor(1111111109 / 30), 8)).toBe('07081804');
    expect(totpCode(secret, Math.floor(59 / 30))).toBe('287082');
  });

  it('round-trips base32 and accepts one step of clock drift', () => {
    const bytes = Buffer.from('factory-mind-secret!');
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
    expect(() => base32Decode('not base32!')).toThrow();
    const secret = base32Encode(bytes);
    const now = Date.parse('2026-10-28T00:00:10Z');
    const step = currentStep(now);
    const key = base32Decode(secret);
    expect(matchTotp(secret, totpCode(key, step), now)).toBe(step);
    expect(matchTotp(secret, totpCode(key, step - 1), now)).toBe(step - 1);
    expect(matchTotp(secret, totpCode(key, step + 1), now)).toBe(step + 1);
    expect(matchTotp(secret, totpCode(key, step - 2), now)).toBeNull();
    expect(matchTotp(secret, 'abcdef', now)).toBeNull();
  });
});

describe('two-factor enrolment and sign-in', () => {
  it('enrols with a confirmed code and returns recovery codes once', async () => {
    expect(await data(fixture.request('/auth/mfa'))).toEqual({
      enabled: false,
      enabledAt: null,
      setupPending: false,
      recoveryCodesRemaining: 0,
    });
    expect(
      (await send('/auth/mfa/setup', { password: 'wrong-password' })).status
    ).toBe(401);
    const setup = await data(send('/auth/mfa/setup', { password: PASSWORD }));
    expect(setup.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.otpauthUrl).toBe(
      `otpauth://totp/FactoryMind%3Aalice%40example.test?secret=${setup.secret}&issuer=FactoryMind&algorithm=SHA1&digits=6&period=30`
    );
    expect((await data(fixture.request('/auth/mfa'))).setupPending).toBe(true);
    const wrong = await send('/auth/mfa/enable', { code: '000000' });
    expect(wrong.status).toBe(401);
    expect((await wrong.json()).error.code).toBe('INVALID_MFA_CODE');
    expect((await send('/auth/mfa/enable', { code: '12345' })).status).toBe(
      400
    );
    const enabled = await data(
      send('/auth/mfa/enable', { code: code(setup.secret) })
    );
    expect(enabled.recoveryCodes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(enabled.recoveryCodes).size).toBe(RECOVERY_CODE_COUNT);
    for (const value of enabled.recoveryCodes)
      expect(value).toMatch(/^[a-km-np-z2-9]{5}-[a-km-np-z2-9]{5}$/);
    const status = await data(fixture.request('/auth/mfa'));
    expect(status).toMatchObject({
      enabled: true,
      setupPending: false,
      recoveryCodesRemaining: 10,
    });
    // Neither the secret nor the codes are stored in readable form.
    const row = fixture.db
      .prepare('SELECT code_hash FROM recovery_codes LIMIT 1')
      .get()!;
    expect(enabled.recoveryCodes).not.toContain(row.code_hash);
    expect((await send('/auth/mfa/setup', { password: PASSWORD })).status).toBe(
      409
    );
  });

  it('requires the second factor at sign-in and refuses replayed codes', async () => {
    const { secret } = await enrol();
    const missing = await login();
    expect(missing.status).toBe(401);
    expect((await missing.json()).error.code).toBe('MFA_REQUIRED');
    expect(missing.headers.get('set-cookie')).toBeNull();
    // A wrong password never reveals whether a second factor is configured.
    const wrongPassword = await login({ password: 'not-the-password' });
    expect((await wrongPassword.json()).error.code).toBe('INVALID_CREDENTIALS');
    // The enrolment code's step is spent; the next step works once.
    expect((await login({ code: code(secret) })).status).toBe(401);
    fixture.advance(30000);
    const next = code(secret);
    const ok = await login({ code: next });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('set-cookie')).toContain(SESSION_COOKIE + '=');
    const replay = await login({ code: next });
    expect(replay.status).toBe(401);
    expect((await replay.json()).error.code).toBe('INVALID_MFA_CODE');
    // An older step is refused after a newer one has been used.
    fixture.advance(30000);
    expect((await login({ code: code(secret, -1) })).status).toBe(401);
  });

  it('accepts each recovery code once and signs out other sessions on enrolment', async () => {
    const older = await login();
    expect(older.status).toBe(200);
    const olderCookie = older.headers.get('set-cookie')!.split(';')[0];
    const { codes } = await enrol();
    // Enrolment signs out sessions created without the second factor, except this one.
    expect(
      (await data(fixture.request('/auth/me', { cookie: olderCookie }))).user
    ).toBeNull();
    expect((await data(fixture.request('/auth/me'))).user.id).toBe(
      fixture.alice.id
    );
    const typed = codes[0].toUpperCase().replace('-', ' ');
    expect((await login({ code: typed })).status).toBe(200);
    const reused = await login({ code: codes[0] });
    expect((await reused.json()).error.code).toBe('INVALID_MFA_CODE');
    expect(
      (await data(fixture.request('/auth/mfa'))).recoveryCodesRemaining
    ).toBe(9);
    const events = (await data(fixture.request('/audit?limit=20'))).items.map(
      (item: { event: string }) => item.event
    );
    expect(events).toEqual(
      expect.arrayContaining(['mfa.enabled', 'mfa.recovery_code_used'])
    );
  });

  it('needs password and code to replace recovery codes or turn it off', async () => {
    const { secret, codes } = await enrol();
    fixture.advance(30000);
    expect(
      (
        await send('/auth/mfa/recovery-codes', {
          password: 'wrong-password',
          code: code(secret),
        })
      ).status
    ).toBe(401);
    const replaced = await data(
      send('/auth/mfa/recovery-codes', {
        password: PASSWORD,
        code: code(secret),
      })
    );
    expect(replaced.recoveryCodes).toHaveLength(10);
    // Old codes stop working.
    expect(
      (await send('/auth/mfa/disable', { password: PASSWORD, code: codes[1] }))
        .status
    ).toBe(401);
    const off = await data(
      send('/auth/mfa/disable', {
        password: PASSWORD,
        code: replaced.recoveryCodes[0],
      })
    );
    expect(off).toEqual({ enabled: false });
    expect((await login()).status).toBe(200);
    expect(
      Number(
        fixture.db
          .prepare('SELECT count(*) AS total FROM recovery_codes')
          .get()!.total
      )
    ).toBe(0);
    expect(
      (await send('/auth/mfa/disable', { password: PASSWORD, code: '123456' }))
        .status
    ).toBe(409);
  });

  it('asks for a code to change the password once enabled', async () => {
    const { secret } = await enrol();
    const change = (extra = {}) =>
      send('/auth/password', {
        currentPassword: PASSWORD,
        newPassword: 'Another-test-password-2026',
        ...extra,
      });
    const missing = await change();
    expect((await missing.json()).error.code).toBe('MFA_REQUIRED');
    fixture.advance(30000);
    expect((await change({ code: code(secret) })).status).toBe(200);
  });

  it('needs a code to create API tokens and webhooks once enabled', async () => {
    const { secret } = await enrol();
    const token = (extra = {}) =>
      send('/auth/tokens', {
        name: 'Collector',
        password: PASSWORD,
        scopes: ['assets:read'],
        expiresInDays: 30,
        ...extra,
      });
    expect((await (await token()).json()).error.code).toBe('MFA_REQUIRED');
    expect((await (await token({ code: '000000' })).json()).error.code).toBe(
      'INVALID_MFA_CODE'
    );
    fixture.advance(30000);
    expect((await token({ code: code(secret) })).status).toBe(201);
    const hook = (extra = {}) =>
      send('/account/webhooks', {
        name: 'Pager',
        url: 'https://hooks.example.com/pager',
        events: ['alert.opened'],
        password: PASSWORD,
        ...extra,
      });
    expect((await (await hook()).json()).error.code).toBe('MFA_REQUIRED');
    fixture.advance(30000);
    const created = await data(hook({ code: code(secret) }));
    const path = '/account/webhooks/' + created.webhook.id;
    expect(
      (
        await (
          await send(
            path,
            {
              url: 'https://other.example.com/hook',
              password: PASSWORD,
              version: 1,
            },
            { method: 'PATCH' }
          )
        ).json()
      ).error.code
    ).toBe('MFA_REQUIRED');
    expect(
      (
        await (
          await send(path + '/rotate-secret', {
            password: PASSWORD,
            version: 1,
          })
        ).json()
      ).error.code
    ).toBe('MFA_REQUIRED');
    fixture.advance(30000);
    expect(
      (
        await send(path + '/rotate-secret', {
          password: PASSWORD,
          code: code(secret),
          version: 1,
        })
      ).status
    ).toBe(200);
  });

  it('shares one guess budget across sign-in, password change and settings', async () => {
    await enrol();
    // Enrolment used two attempts; eight wrong sign-in codes reach the limit of ten.
    for (let attempt = 0; attempt < 8; attempt += 1)
      expect((await login({ code: '000000' })).status).toBe(401);
    const change = await send('/auth/password', {
      currentPassword: PASSWORD,
      newPassword: 'Another-test-password-2026',
      code: '000000',
    });
    expect(change.status).toBe(429);
  });

  it('budgets code guesses per account', async () => {
    await enrol();
    let status = 0;
    for (let attempt = 0; attempt < 12; attempt += 1)
      status = (
        await send('/auth/mfa/disable', { password: PASSWORD, code: '000000' })
      ).status;
    expect(status).toBe(429);
  });
});

describe('session management', () => {
  it('lists sessions with their device and signs out one remotely', async () => {
    const other = await login();
    const otherCookie = other.headers.get('set-cookie')!.split(';')[0];
    const sessions = (await data(fixture.request('/auth/sessions'))).items;
    expect(sessions).toHaveLength(2);
    const remote = sessions.find((item: { current: boolean }) => !item.current);
    expect(remote).toMatchObject({ userAgent: 'Vitest browser' });
    expect(remote.lastSeenAt).not.toBeNull();
    expect(
      (
        await fixture.request('/auth/sessions/' + remote.id, {
          method: 'DELETE',
          cookie: fixture.bob.cookie,
        })
      ).status
    ).toBe(404);
    expect(
      await data(
        fixture.request('/auth/sessions/' + remote.id, { method: 'DELETE' })
      )
    ).toEqual({ revoked: true });
    expect(
      (await data(fixture.request('/auth/me', { cookie: otherCookie }))).user
    ).toBeNull();
    // Revoking the current session signs this browser out.
    const current = (await data(fixture.request('/auth/sessions'))).items[0];
    const self = await fixture.request('/auth/sessions/' + current.id, {
      method: 'DELETE',
    });
    expect(await self.json()).toMatchObject({ data: { signedOut: true } });
    expect(self.headers.get('set-cookie')).toContain('Max-Age=0');
  });
});
