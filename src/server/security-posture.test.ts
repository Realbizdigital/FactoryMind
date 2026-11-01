// @vitest-environment node
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { SESSION_LIMIT } from './auth';
import { pruneDatabase } from './database';
import { recordTokenUse } from './integration-tokens';
import { base32Decode, currentStep, totpCode } from './mfa';
import { configureWebhookDispatch, WEBHOOK_DISABLE_AFTER } from './operations';
import { loadKeyRing, sealStoredSecrets, useKeyRing } from './secret-box';
import { digest } from './security';
import {
  postureCheckIds,
  postureGrade,
  postureScore,
  securityPosture,
  type PostureReport,
  type Severity,
} from './security-posture';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
let restore: () => void;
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
const PASSWORD = 'Test-only-password-2026';
const DAY = 86400000;
const newKeys = () =>
  loadKeyRing({ FACTORYMIND_ENCRYPTION_KEY: randomBytes(32).toString('hex') });
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
const as =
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
const alice = () => as(fixture.alice.cookie);
const posture = (cookie = fixture.alice.cookie): Promise<PostureReport> =>
  data(as(cookie)('/account/security-posture'));
/** Alice's report as her owner view at a later time, past her session's expiry. */
const at = (now: number) =>
  securityPosture(fixture.db, fixture.alice.id, 'owner', now);
const ids = (report: PostureReport) => report.findings.map(({ id }) => id);
const finding = (report: PostureReport, id: string) =>
  report.findings.find((item) => item.id === id);
async function enrol(cookie: string) {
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
async function join(role: string, member = fixture.bob) {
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
const webhook = (name: string) =>
  data(
    alice()('/account/webhooks', {
      name,
      url: 'https://hooks.example.com/' + name.toLowerCase(),
      events: ['alert.opened'],
      password: PASSWORD,
    })
  );
/** Create a token for Alice a second after the previous one, so names list in order. */
function mint(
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

describe('findings', () => {
  it('gives a well-kept workspace full marks', async () => {
    useKeyRing(newKeys());
    await enrol(fixture.alice.cookie);
    expect(await posture()).toEqual({
      score: 100,
      grade: 'A',
      checkedAt: new Date(fixture.now()).toISOString(),
      findings: [],
      passed: postureCheckIds,
    });
    expect(postureCheckIds).toHaveLength(14);
  });

  it('raises and clears the two-factor findings', async () => {
    useKeyRing(newKeys());
    const fresh = await posture();
    expect(fresh).toMatchObject({ score: 80, grade: 'B' });
    expect(fresh.findings).toEqual([
      {
        id: 'owner-mfa-off',
        severity: 'high',
        title: 'The workspace owner has no two-factor authentication',
        count: 1,
        detail: expect.stringContaining('stolen password'),
        remediation: expect.stringContaining('Sign-in security'),
      },
    ]);
    await join('technician');
    let report = await posture();
    expect(ids(report)).toEqual([
      'owner-mfa-off',
      'members-mfa-off',
      'team-mfa-optional',
    ]);
    expect(finding(report, 'members-mfa-off')?.detail).toBe(
      '1 member signs in to this workspace with a password alone: bob.'
    );
    expect(report).toMatchObject({ score: 60, grade: 'C' });
    await enrol(fixture.bob.cookie);
    const carol = await fixture.seed('carol@example.test');
    await join('viewer', carol);
    report = await posture();
    // Ranked by severity, then by how many members each finding covers.
    expect(report.findings.map(({ id, count }) => [id, count])).toEqual([
      ['owner-mfa-off', 1],
      ['team-mfa-optional', 2],
      ['members-mfa-off', 1],
    ]);
    expect(finding(report, 'members-mfa-off')?.detail).toContain(': carol.');
    // Once required, members without a second factor are refused, not exposed.
    await data(alice()('/account/team', { requireMfa: true }, 'PATCH'));
    expect(ids(await posture())).toEqual(['owner-mfa-off']);
    await enrol(fixture.alice.cookie);
    expect(await posture()).toMatchObject({ score: 100, findings: [] });
  });

  it('flags idle, broad and expiring API tokens until they are dealt with', async () => {
    const press = await data(
      alice()('/assets', { name: 'Line 3 press', equipmentType: 'Press' })
    );
    const reader = await mint('Summary reader', ['summary:read']);
    const erp = await mint('ERP sync', [
      'work-orders:read',
      'work-orders:write',
    ]);
    const dashboard = await mint('Dashboard', [
      'assets:read',
      'telemetry:read',
      'work-orders:read',
      'alerts:read',
      'summary:read',
      'production:read',
    ]);
    // Bound to one asset, a telemetry writer is as narrow as a token gets.
    await mint(
      'Press sensor',
      ['assets:read', 'telemetry:write'],
      90,
      press.id
    );
    // Queueing work requests for review does not make a token broad.
    await mint('Trial', ['summary:read', 'requests:write'], 5);
    let report = await posture();
    expect(finding(report, 'tokens-broad')).toMatchObject({
      severity: 'medium',
      count: 2,
      detail:
        '2 active API tokens hold a write scope or 6 or more scopes for the whole workspace: ERP sync, Dashboard.',
    });
    expect(finding(report, 'tokens-expiring')).toMatchObject({
      severity: 'low',
      count: 1,
      detail: expect.stringMatching(
        /relying on it will then be refused: Trial\.$/
      ),
    });
    expect(report.passed).toContain('tokens-unused');
    // A month on, the trial token has expired and nothing has been used.
    const later = fixture.now() + 31 * DAY;
    report = at(later);
    expect(report.findings.map(({ id, count }) => [id, count])).toEqual([
      ['owner-mfa-off', 1],
      ['tokens-broad', 2],
      ['tokens-unused', 4],
    ]);
    recordTokenUse(fixture.db, reader.token.id, later);
    expect(finding(at(later), 'tokens-unused')?.count).toBe(3);
    for (const { token } of [erp, dashboard])
      await data(alice()('/auth/tokens/' + token.id, undefined, 'DELETE'));
    report = at(later);
    expect(report.passed).toEqual(
      expect.arrayContaining(['tokens-broad', 'tokens-expiring'])
    );
    expect(finding(report, 'tokens-unused')?.detail).toBe(
      '1 active API token has not been used for 30 days or more: Press sensor.'
    );
  });

  it('flags failing, stale and unreadable webhooks without revealing secrets', async () => {
    const keys = newKeys();
    useKeyRing(keys);
    const pager = await webhook('Pager');
    const ops = await webhook('Ops');
    const webhookChecks = [
      'webhooks-disabled',
      'webhook-secrets-stale',
      'webhook-secrets-unreadable',
      'secrets-unencrypted',
    ];
    expect((await posture()).passed).toEqual(
      expect.arrayContaining(webhookChecks)
    );
    // Switched off by the owner: a decision, not a failure.
    await data(
      alice()(
        '/account/webhooks/' + ops.webhook.id,
        { enabled: false, version: 1 },
        'PATCH'
      )
    );
    expect((await posture()).passed).toContain('webhooks-disabled');
    // Switched off by the dispatcher, as after the last of five failed deliveries.
    fixture.db
      .prepare(
        'UPDATE webhooks SET enabled = 0, failure_streak = ?, version = version + 1 WHERE id = ?'
      )
      .run(WEBHOOK_DISABLE_AFTER, pager.webhook.id);
    let report = await posture();
    expect(finding(report, 'webhooks-disabled')).toMatchObject({
      severity: 'medium',
      count: 1,
      detail: expect.stringMatching(/no longer delivered: Pager\.$/),
    });
    await data(
      alice()(
        '/account/webhooks/' + pager.webhook.id,
        { enabled: true, version: 2 },
        'PATCH'
      )
    );
    expect((await posture()).passed).toContain('webhooks-disabled');
    fixture.db
      .prepare('UPDATE webhooks SET updated_at = ? WHERE user_id = ?')
      .run(new Date(fixture.now() - 181 * DAY).toISOString(), fixture.alice.id);
    expect(finding(await posture(), 'webhook-secrets-stale')).toMatchObject({
      severity: 'low',
      count: 2,
    });
    const rotated = await data(
      alice()(`/account/webhooks/${pager.webhook.id}/rotate-secret`, {
        password: PASSWORD,
        version: 3,
      })
    );
    expect(finding(await posture(), 'webhook-secrets-stale')?.detail).toBe(
      '1 webhook has kept the same signing secret, with no other change, for 180 days or more: Ops.'
    );
    // The operator restarts with a different key.
    useKeyRing(newKeys());
    report = await posture();
    expect(report.findings[0]).toMatchObject({
      id: 'webhook-secrets-unreadable',
      severity: 'high',
      count: 2,
    });
    const text = JSON.stringify(report);
    for (const secret of [pager.secret, ops.secret, rotated.secret, 'enc:v1'])
      expect(text).not.toContain(secret);
    expect(text).not.toContain('whsec_');
    useKeyRing(keys);
    expect((await posture()).passed).toContain('webhook-secrets-unreadable');
  });

  it('reports secrets kept without encryption with the operator fix', async () => {
    useKeyRing(loadKeyRing({}));
    expect((await posture()).passed).toContain('secrets-unencrypted');
    await data(alice()('/auth/mfa/setup', { password: PASSWORD }));
    const missing = {
      count: 1,
      detail: expect.stringContaining('no usable encryption key'),
      remediation: expect.stringContaining('set FACTORYMIND_ENCRYPTION_KEY'),
    };
    expect(finding(await posture(), 'secrets-unencrypted')).toMatchObject(
      missing
    );
    // A malformed key is logged at startup and counts as no key here.
    useKeyRing(undefined);
    vi.stubEnv('FACTORYMIND_ENCRYPTION_KEY', 'not-a-key');
    expect(finding(await posture(), 'secrets-unencrypted')).toMatchObject(
      missing
    );
    vi.unstubAllEnvs();
    const keys = newKeys();
    useKeyRing(keys);
    const unsealed = finding(await posture(), 'secrets-unencrypted');
    expect(unsealed).toMatchObject({
      count: 1,
      detail:
        '1 two-factor seed or webhook signing secret of this workspace is still stored in plain text from before the encryption key was configured.',
    });
    expect(unsealed?.remediation).not.toContain('set FACTORYMIND');
    sealStoredSecrets(fixture.db, keys);
    expect((await posture()).passed).toContain('secrets-unencrypted');
  });

  it('flags lingering and admin invitations until they are revoked', async () => {
    const viewer = await data(
      alice()('/account/team/invitations', {
        role: 'viewer',
        expiresInDays: 14,
      })
    );
    await data(
      alice()('/account/team/invitations', { role: 'admin', expiresInDays: 7 })
    );
    let report = await posture();
    expect(finding(report, 'invitations-admin')).toMatchObject({
      severity: 'medium',
      count: 1,
    });
    expect(report.passed).toContain('invitations-stale');
    // Eight days on the admin code has expired; the viewer code is still waiting.
    const later = fixture.now() + 8 * DAY;
    report = at(later);
    expect(report.passed).toContain('invitations-admin');
    expect(finding(report, 'invitations-stale')).toMatchObject({
      severity: 'low',
      count: 1,
      detail: expect.stringMatching(/^1 invitation code has been waiting/),
    });
    await data(
      alice()(
        '/account/team/invitations/' + viewer.invitation.id,
        undefined,
        'DELETE'
      )
    );
    expect(at(later).passed).toContain('invitations-stale');
  });

  it('flags an owner at the session limit and audit events from before the chain', async () => {
    const extra = fixture.db.prepare(
      'INSERT INTO sessions (token_hash, user_id, created_ms, expires_ms, id) VALUES (?, ?, ?, ?, ?)'
    );
    for (let index = 1; index < SESSION_LIMIT; index += 1)
      extra.run(
        digest(randomUUID()),
        fixture.alice.id,
        fixture.now(),
        fixture.now() + 3600000,
        randomUUID()
      );
    expect(finding(await posture(), 'owner-sessions-many')).toMatchObject({
      severity: 'low',
      count: SESSION_LIMIT,
    });
    expect((await posture(fixture.bob.cookie)).passed).toContain(
      'owner-sessions-many'
    );
    expect(at(fixture.now() + 7200000).passed).toContain('owner-sessions-many');
    // Chained history first, then rows written before the chain existed.
    await data(alice()('/assets', { name: 'Kiln', equipmentType: 'Kiln' }));
    const legacy = fixture.db.prepare(
      "INSERT INTO audit_events (id, user_id, event, resource_id, metadata_json, created_at) VALUES (?, ?, 'asset.created', NULL, '{}', ?)"
    );
    for (const day of ['01', '02', '03'])
      legacy.run(
        randomUUID(),
        fixture.alice.id,
        `2026-03-${day}T00:00:00.000Z`
      );
    expect(finding(await posture(), 'audit-unchained')).toMatchObject({
      count: 3,
      detail:
        '3 audit events were recorded before the tamper-evident hash chain existed, so verification cannot vouch for them.',
    });
    expect((await posture(fixture.bob.cookie)).passed).toContain(
      'audit-unchained'
    );
    pruneDatabase(fixture.db, fixture.now(), 90);
    expect((await posture()).passed).toContain('audit-unchained');
  });
});

describe('access', () => {
  it('admits the owner and admins, refuses other roles and integration tokens', async () => {
    const auditor = await mint('Auditor', ['audit:read'], 3);
    await webhook('Pager');
    fixture.db
      .prepare('UPDATE webhooks SET updated_at = ?')
      .run(new Date(fixture.now() - 200 * DAY).toISOString());
    await join('admin');
    const owner = await posture();
    const admin = await posture(fixture.bob.cookie);
    const summary = (report: PostureReport) =>
      report.findings.map(({ id, count }) => [id, count]);
    expect(summary(admin)).toEqual(
      summary(owner).filter(([id]) => id !== 'owner-mfa-off')
    );
    expect(admin.score).toBe(postureScore(admin.findings));
    // Admins see the members they manage, but not the owner's credentials by name.
    expect(finding(owner, 'tokens-expiring')?.detail).toMatch(/: Auditor\.$/);
    expect(finding(owner, 'webhook-secrets-stale')?.detail).toMatch(
      /: Pager\.$/
    );
    expect(JSON.stringify(admin)).not.toMatch(/Auditor|Pager/);
    expect(finding(admin, 'members-mfa-off')?.detail).toContain(': bob.');
    for (const role of ['planner', 'technician', 'viewer']) {
      await data(
        alice()('/account/team/members/' + fixture.bob.id, { role }, 'PATCH')
      );
      const refused = await as(fixture.bob.cookie)('/account/security-posture');
      expect(refused.status, role).toBe(403);
      expect((await refused.json()).error.code).toBe('ROLE_FORBIDDEN');
    }
    const bearer = await fixture.request('/account/security-posture', {
      cookie: '',
      origin: '',
      headers: { Authorization: 'Bearer ' + auditor.secret },
    });
    expect(bearer.status).toBe(403);
    expect((await bearer.json()).error.code).toBe('SESSION_REQUIRED');
    expect(
      (await fixture.request('/account/security-posture', { cookie: '' }))
        .status
    ).toBe(401);
  });

  it("keeps the owner's own sign-in security out of an admin's report", async () => {
    // A pending owner seed in plain text, the owner at the session limit, no second factor.
    useKeyRing(loadKeyRing({}));
    await data(alice()('/auth/mfa/setup', { password: PASSWORD }));
    const extra = fixture.db.prepare(
      'INSERT INTO sessions (token_hash, user_id, created_ms, expires_ms, id) VALUES (?, ?, ?, ?, ?)'
    );
    for (let index = 1; index < SESSION_LIMIT; index += 1)
      extra.run(
        digest(randomUUID()),
        fixture.alice.id,
        fixture.now(),
        fixture.now() + 3600000,
        randomUUID()
      );
    await join('admin');
    const ownerOnly = ['owner-mfa-off', 'owner-sessions-many'];
    const owner = await posture();
    expect(ids(owner)).toEqual(expect.arrayContaining(ownerOnly));
    expect(finding(owner, 'secrets-unencrypted')?.count).toBe(1);
    const admin = await posture(fixture.bob.cookie);
    for (const id of ownerOnly) {
      expect(ids(admin)).not.toContain(id);
      expect(admin.passed).not.toContain(id);
    }
    // The pending seed is the owner's two-factor state: admins count webhook secrets only.
    expect(admin.passed).toContain('secrets-unencrypted');
    await webhook('Pager');
    expect(
      finding(await posture(fixture.bob.cookie), 'secrets-unencrypted')
    ).toMatchObject({
      count: 1,
      detail: expect.stringMatching(
        /^The server has no usable encryption key, so 1 webhook signing secret of this workspace is stored/
      ),
    });
    expect(finding(await posture(), 'secrets-unencrypted')?.count).toBe(2);
    // Enrolling changes nothing an admin can see.
    const before = await posture(fixture.bob.cookie);
    await enrol(fixture.alice.cookie);
    const after = await posture(fixture.bob.cookie);
    expect({ ...after, checkedAt: before.checkedAt }).toEqual(before);
  });

  it('reviews only the workspace the session acts in', async () => {
    await mint('ERP sync', ['work-orders:write']);
    await webhook('Pager');
    await data(alice()('/account/team/invitations', { role: 'admin' }));
    await join('technician');
    expect(ids(await posture())).toEqual([
      'owner-mfa-off',
      'members-mfa-off',
      'team-mfa-optional',
      'tokens-broad',
      'secrets-unencrypted',
      'invitations-admin',
    ]);
    await data(
      as(fixture.bob.cookie)('/account/memberships/active', {
        workspaceId: fixture.bob.id,
      })
    );
    const own = await posture(fixture.bob.cookie);
    expect(ids(own)).toEqual(['owner-mfa-off']);
    expect(JSON.stringify(own)).not.toMatch(/ERP sync|Pager|alice/);
  });
});

describe('scoring', () => {
  const of = (...list: Severity[]) => list.map((severity) => ({ severity }));
  it('caps what each severity can cost and grades the score', () => {
    expect(postureScore([])).toBe(100);
    expect(postureScore(of('high'))).toBe(80);
    expect(postureScore(of('high', 'high', 'high'))).toBe(60);
    expect(postureScore(of('medium', 'medium', 'medium', 'medium'))).toBe(70);
    expect(postureScore(of(...Array<Severity>(6).fill('low')))).toBe(90);
    expect(postureScore(of('critical'))).toBe(60);
    expect(
      postureScore(of('critical', 'critical', 'critical', 'high', 'high'))
    ).toBe(0);
    expect([90, 89, 75, 74, 60, 59, 40, 39, 0].map(postureGrade)).toEqual([
      'A',
      'B',
      'B',
      'C',
      'C',
      'D',
      'D',
      'F',
      'F',
    ]);
  });

  it('publishes every check id in OpenAPI', () => {
    const schemas = JSON.parse(readFileSync('docs/openapi.json', 'utf8'))
      .components.schemas;
    expect(schemas.PostureFinding.properties.id.enum).toEqual(postureCheckIds);
    expect(schemas.PostureReport.properties.passed.items.enum).toEqual(
      postureCheckIds
    );
  });
});
