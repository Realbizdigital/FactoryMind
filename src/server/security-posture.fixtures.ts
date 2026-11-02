import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { base32Decode, currentStep, totpCode } from './mfa';
import { configureWebhookDispatch } from './operations';
import { loadKeyRing, useKeyRing } from './secret-box';
import { securityPosture, type PostureReport } from './security-posture';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
let restore: () => void;
/** A fresh backend per test; keys, environment stubs and dispatch settings are restored after. */
export function setupSecurityPostureFixture() {
  beforeEach(async () => {
    fixture = await backendFixture();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    restore = configureWebhookDispatch({ automatic: false });
  });
  afterEach(() => {
    useKeyRing(undefined);
    vi.unstubAllEnvs();
    restore();
    fixture.db.close();
    vi.restoreAllMocks();
  });
}
export const PASSWORD = 'Test-only-password-2026';
export const DAY = 86400000;
export const newKeys = () =>
  loadKeyRing({ FACTORYMIND_ENCRYPTION_KEY: randomBytes(32).toString('hex') });
export async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
export const as =
  (cookie: string) =>
  (
    path: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST'
  ) =>
    fixture.request(path, {
      method,
      cookie,
      ...(body === undefined ? {} : { body }),
    });
export const alice = () => as(fixture.alice.cookie);
export const posture = (
  cookie = fixture.alice.cookie
): Promise<PostureReport> => data(as(cookie)('/account/security-posture'));
/** Alice's report as her owner view at a later time, past her session's expiry. */
export const at = (now: number) =>
  securityPosture(fixture.db, fixture.alice.id, 'owner', now);
export const ids = (report: PostureReport) =>
  report.findings.map(({ id }) => id);
export const finding = (report: PostureReport, id: string) =>
  report.findings.find((item) => item.id === id);
export async function enrol(cookie: string) {
  const setup = await data(
    as(cookie)('/auth/mfa/setup', { password: PASSWORD })
  );
  await data(
    as(cookie)('/auth/mfa/enable', {
      code: totpCode(base32Decode(setup.secret), currentStep(fixture.now())),
    })
  );
}
/** Alice invites `member` with `role`; they join and switch to her workspace. */
export async function join(role: string, member = fixture.bob) {
  const invite = await data(
    alice()('/account/team/invitations', { role, expiresInDays: 3 })
  );
  await data(
    as(member.cookie)('/account/memberships/accept', { code: invite.code })
  );
  await data(
    as(member.cookie)('/account/memberships/active', {
      workspaceId: fixture.alice.id,
    })
  );
}
export const webhook = (name: string) =>
  data(
    alice()('/account/webhooks', {
      name,
      url: 'https://hooks.example.com/' + name.toLowerCase(),
      events: ['alert.opened'],
      password: PASSWORD,
    })
  );
/** Create a token for Alice a second after the previous one, so names list in order. */
export function mint(
  name: string,
  scopes: string[],
  expiresInDays = 90,
  assetId?: string
) {
  fixture.advance(1000);
  return data(
    alice()('/auth/tokens', {
      name,
      password: PASSWORD,
      scopes,
      expiresInDays,
      ...(assetId ? { assetId } : {}),
    })
  );
}
