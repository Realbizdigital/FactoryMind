import { randomBytes, randomUUID } from 'node:crypto';
import { openDatabase } from '@/server/database';
import { createApi } from '@/server/api';
import { createServiceLogger } from '@/server/logger';
import type { BackendConfig } from '@/server/config';
import { digest, hashPassword, SESSION_COOKIE } from '@/server/security';
const passwordHash = hashPassword('Test-only-password-2026');
export async function backendFixture() {
  const db = openDatabase(':memory:');
  let now = Date.parse('2026-10-28T00:00:00.000Z');
  const config: BackendConfig = {
    origin: 'http://localhost:9002',
    secureCookies: false,
    registrationToken: 'test-only-invitation-token-with-48-characters-long',
    sessionHours: 8,
  };
  async function seed(email: string) {
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    db.prepare(
      'INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(
      id,
      email,
      email.split('@')[0],
      await passwordHash,
      new Date(now).toISOString()
    );
    db.prepare(
      'INSERT INTO sessions (token_hash, user_id, created_ms, expires_ms, id) VALUES (?, ?, ?, ?, ?)'
    ).run(digest(token), id, now, now + 28800000, randomUUID());
    return { id, email, token, cookie: SESSION_COOKIE + '=' + token };
  }
  const alice = await seed('alice@example.test');
  const bob = await seed('bob@example.test');
  const api = createApi(
    db,
    config,
    () => now,
    createServiceLogger({ write() {} })
  );
  function request(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      cookie?: string;
      origin?: string;
      headers?: Record<string, string>;
    } = {}
  ) {
    const headers: Record<string, string> = {
      cookie: options.cookie ?? alice.cookie,
      origin: options.origin ?? config.origin,
      ...(options.body !== undefined
        ? { 'content-type': 'application/json' }
        : {}),
      ...options.headers,
    };
    if (options.origin === '') delete headers.origin;
    if (options.cookie === '') delete headers.cookie;
    return api(
      new Request(config.origin + '/api/v1' + path, {
        method: options.method || 'GET',
        headers,
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      })
    );
  }
  return {
    db,
    config,
    alice,
    bob,
    /** Add another signed-in account, for example a third team member. */
    seed,
    api,
    request,
    now: () => now,
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
  };
}
export const reportDraft = {
  kind: 'planning',
  title: 'Line A plan',
  summary: 'Plan summary',
  metrics: { goodUnits: 120, dailyCost: 12.5 },
};
