import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { directory, env, invitation, request, session } from './harness.mjs';

/** RFC 6238 code for a base32 secret, as an authenticator app computes it. */
function totp(secret, now) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const character of secret)
    bits += alphabet.indexOf(character).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30000)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(
    6,
    '0'
  );
}

/** Two-factor sign-in on a second account, and secrets encrypted at rest. */
export async function checkTwoFactor({ password }) {
  // Two-factor sign-in on a second account, without disturbing the first session.
  const firstCookie = session.cookie;
  const guarded = `smoke-mfa-${randomUUID()}@example.test`;
  await request('/auth/register', {
    method: 'POST',
    body: {
      email: guarded,
      name: 'Two-factor fixture',
      password,
      registrationToken: invitation,
    },
  });
  await request('/auth/login', {
    method: 'POST',
    body: { email: guarded, password },
  });
  const enrol = await request('/auth/mfa/setup', {
    method: 'POST',
    body: { password },
  });
  const enabled = await request('/auth/mfa/enable', {
    method: 'POST',
    body: { code: totp(enrol.data.secret, Date.now()) },
  });
  assert.equal(enabled.data.recoveryCodes.length, 10);
  await request('/auth/logout', { method: 'POST' });
  const challenged = await request('/auth/login', {
    method: 'POST',
    body: { email: guarded, password },
  });
  assert.equal(challenged.error.code, 'MFA_REQUIRED');
  const recovered = await request('/auth/login', {
    method: 'POST',
    body: { email: guarded, password, code: enabled.data.recoveryCodes[0] },
  });
  assert.equal(recovered.response.status, 200);
  assert.equal((await request('/auth/sessions')).data.items.length, 1);
  session.cookie = firstCookie;
  if (directory) {
    // Seeds and signing secrets reach the database only in encrypted form.
    const { DatabaseSync } = await import('node:sqlite');
    const stored = new DatabaseSync(env.FACTORYMIND_DB_PATH, {
      readOnly: true,
    });
    const values = [
      ...stored
        .prepare(
          'SELECT totp_secret AS value FROM users WHERE totp_secret IS NOT NULL'
        )
        .all(),
      ...stored.prepare('SELECT secret AS value FROM webhooks').all(),
    ].map((row) => String(row.value));
    stored.close();
    assert.ok(values.length >= 2);
    assert.ok(values.every((value) => value.startsWith('enc:v1:')));
  }
}
