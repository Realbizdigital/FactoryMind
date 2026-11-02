// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SESSION_LIMIT } from './auth';
import { loadKeyRing, useKeyRing } from './secret-box';
import { digest } from './security';
import {
  postureCheckIds,
  postureGrade,
  postureScore,
  type PostureReport,
  type Severity,
} from './security-posture';
import {
  alice,
  as,
  data,
  DAY,
  enrol,
  finding,
  fixture,
  ids,
  join,
  mint,
  PASSWORD,
  posture,
  setupSecurityPostureFixture,
  webhook,
} from './security-posture.fixtures';

setupSecurityPostureFixture();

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
