// @vitest-environment node
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { base32Decode, currentStep, totpCode } from './mfa';
import {
  isSealed,
  loadKeyRing,
  openSecret,
  sealSecret,
  sealStoredSecrets,
  secretHealth,
  sealedKeyId,
  useKeyRing,
  type KeyRing,
} from './secret-box';
import { configureWebhookDispatch, dispatchWebhooks } from './operations';
import { createHmac } from 'node:crypto';

const hex = () => randomBytes(32).toString('hex');
const ring = (current?: string, previous?: string): KeyRing =>
  loadKeyRing({
    FACTORYMIND_ENCRYPTION_KEY: current,
    FACTORYMIND_ENCRYPTION_PREVIOUS_KEY: previous,
  });

describe('sealing primitives', () => {
  it('round-trips, binds each value to its record and uses a fresh nonce', () => {
    const keys = ring(hex());
    const sealed = sealSecret('JBSWY3DPEHPK3PXP', 'totp:alice', keys);
    expect(isSealed(sealed)).toBe(true);
    expect(sealed).toMatch(/^enc:v1:[0-9a-f]{8}:[\w-]{16}:[\w-]+$/);
    expect(sealed).not.toContain('JBSWY3DPEHPK3PXP');
    expect(sealSecret('JBSWY3DPEHPK3PXP', 'totp:alice', keys)).not.toBe(sealed);
    expect(openSecret(sealed, 'totp:alice', keys)).toBe('JBSWY3DPEHPK3PXP');
    // Copied onto another account, or edited, it no longer opens.
    expect(() => openSecret(sealed, 'totp:bob', keys)).toThrow(
      'failed authentication'
    );
    const tampered = sealed.slice(0, -2) + (sealed.endsWith('A') ? 'B' : 'A');
    expect(() => openSecret(tampered, 'totp:alice', keys)).toThrow();
    expect(() => openSecret(sealed, 'totp:alice', ring(hex()))).toThrow(
      'not configured'
    );
    // Without a key nothing is sealed and plain values read as before.
    expect(sealSecret('plain', 'x', ring())).toBe('plain');
    expect(openSecret('plain', 'x', keys)).toBe('plain');
  });

  it('accepts hex or base64 keys and rejects anything else', () => {
    const bytes = randomBytes(32);
    expect(ring(bytes.toString('hex')).current?.id).toBe(
      ring(bytes.toString('base64')).current?.id
    );
    for (const bad of ['short', randomBytes(16).toString('hex')])
      expect(() => ring(bad)).toThrow('32 random bytes');
    expect(() => ring(undefined, hex())).toThrow(
      'needs FACTORYMIND_ENCRYPTION_KEY'
    );
  });
});

describe('encryption at rest', () => {
  let fixture: Awaited<ReturnType<typeof backendFixture>>;
  let restore: () => void;
  beforeEach(async () => {
    fixture = await backendFixture();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    restore = configureWebhookDispatch({ automatic: false });
  });
  afterEach(() => {
    useKeyRing(undefined);
    restore();
    fixture.db.close();
    vi.restoreAllMocks();
  });
  const send = (path: string, body?: unknown) =>
    fixture.request(path, { method: 'POST', body });
  const PASSWORD = 'Test-only-password-2026';
  const stored = (sql: string) => String(fixture.db.prepare(sql).get()!.value);

  it('seals TOTP seeds and webhook secrets and keeps both working', async () => {
    const keys = ring(hex());
    useKeyRing(keys);
    const setup = (
      await (await send('/auth/mfa/setup', { password: PASSWORD })).json()
    ).data;
    const pending = stored('SELECT totp_pending_secret AS value FROM users');
    expect(isSealed(pending)).toBe(true);
    expect(pending).not.toContain(setup.secret);
    const code = totpCode(
      base32Decode(setup.secret),
      currentStep(fixture.now())
    );
    expect((await send('/auth/mfa/enable', { code })).status).toBe(200);
    expect(isSealed(stored('SELECT totp_secret AS value FROM users'))).toBe(
      true
    );
    fixture.advance(30000);
    const created = (
      await (
        await send('/account/webhooks', {
          name: 'Pager',
          url: 'https://hooks.example.com/pager',
          events: ['alert.opened'],
          password: PASSWORD,
          code: totpCode(
            base32Decode(setup.secret),
            currentStep(fixture.now())
          ),
        })
      ).json()
    ).data;
    const sealedHook = stored('SELECT secret AS value FROM webhooks');
    expect(isSealed(sealedHook)).toBe(true);
    expect(created.webhook.secretPrefix).toBe(created.secret.slice(0, 12));
    // Deliveries are still signed with the real secret.
    const sent: { body: string; headers: Record<string, string> }[] = [];
    restore();
    restore = configureWebhookDispatch({
      automatic: false,
      transport: async (request) => {
        sent.push(request);
        return { status: 204 };
      },
    });
    await send('/account/webhooks/' + created.webhook.id + '/test');
    const [t, v1] = sent[0].headers['X-FactoryMind-Signature']
      .split(',')
      .map((part) => part.split('=')[1]);
    expect(
      createHmac('sha256', created.secret)
        .update(`${t}.${sent[0].body}`)
        .digest('hex')
    ).toBe(v1);
    // Without the key the secrets cannot be used, and listing still works.
    useKeyRing(ring());
    expect(
      (
        await (
          await fixture.request('/account/webhooks/' + created.webhook.id)
        ).json()
      ).data.secretPrefix
    ).toBe('unavailable');
    expect(secretHealth(fixture.db)).toEqual({
      encryption: false,
      plain: 0,
      unreadable: 2,
    });
    await dispatchWebhooks(fixture.db, fixture.now());
  });

  it('keeps recovery codes working when the seed cannot be opened', async () => {
    useKeyRing(ring(hex()));
    const setup = (
      await (await send('/auth/mfa/setup', { password: PASSWORD })).json()
    ).data;
    const seed = base32Decode(setup.secret);
    const enabled = (
      await (
        await send('/auth/mfa/enable', {
          code: totpCode(seed, currentStep(fixture.now())),
        })
      ).json()
    ).data;
    fixture.advance(30000);
    // The operator restarts without the key.
    useKeyRing(ring());
    const login = (code?: string) =>
      fixture.request('/auth/login', {
        method: 'POST',
        cookie: '',
        body: { email: fixture.alice.email, password: PASSWORD, code },
      });
    const required = await login();
    expect((await required.json()).error.code).toBe('MFA_REQUIRED');
    const status = await fixture.request('/auth/mfa');
    expect((await status.json()).data.enabled).toBe(true);
    const refused = await login(totpCode(seed, currentStep(fixture.now())));
    expect(refused.status).toBe(503);
    expect((await refused.json()).error.code).toBe('MFA_UNAVAILABLE');
    expect((await login(enabled.recoveryCodes[0])).status).toBe(200);
  });

  it('seals existing plain secrets and re-keys during rotation', async () => {
    await send('/auth/mfa/setup', { password: PASSWORD });
    const plain = stored('SELECT totp_pending_secret AS value FROM users');
    expect(isSealed(plain)).toBe(false);
    expect(() => sealStoredSecrets(fixture.db, ring())).toThrow(
      'Set FACTORYMIND_ENCRYPTION_KEY'
    );
    const first = hex();
    expect(sealStoredSecrets(fixture.db, ring(first))).toEqual({
      sealed: 1,
      rekeyed: 0,
      unchanged: 0,
    });
    const sealed = stored('SELECT totp_pending_secret AS value FROM users');
    expect(openSecret(sealed, 'totp:' + fixture.alice.id, ring(first))).toBe(
      plain
    );
    const second = hex();
    const rotation = ring(second, first);
    expect(secretHealth(fixture.db, rotation)).toEqual({
      encryption: true,
      plain: 0,
      unreadable: 0,
    });
    expect(sealStoredSecrets(fixture.db, rotation)).toEqual({
      sealed: 0,
      rekeyed: 1,
      unchanged: 0,
    });
    const rekeyed = stored('SELECT totp_pending_secret AS value FROM users');
    expect(sealedKeyId(rekeyed)).toBe(ring(second).current!.id);
    expect(sealStoredSecrets(fixture.db, ring(second))).toEqual({
      sealed: 0,
      rekeyed: 0,
      unchanged: 1,
    });
    // A value no configured key opens stops the whole run and changes nothing.
    fixture.db
      .prepare('UPDATE users SET totp_secret = ? WHERE id = ?')
      .run(
        sealSecret('X', 'totp:' + fixture.alice.id, ring(hex())),
        fixture.alice.id
      );
    expect(() => sealStoredSecrets(fixture.db, ring(second))).toThrow(
      'not configured'
    );
    expect(stored('SELECT totp_pending_secret AS value FROM users')).toBe(
      rekeyed
    );
  });
});
