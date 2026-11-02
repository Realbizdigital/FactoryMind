// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { SESSION_LIMIT } from './auth';
import { pruneDatabase } from './database';
import { recordTokenUse } from './integration-tokens';
import { WEBHOOK_DISABLE_AFTER } from './operations';
import { loadKeyRing, sealStoredSecrets, useKeyRing } from './secret-box';
import { digest } from './security';
import { postureCheckIds } from './security-posture';
import {
  alice,
  at,
  data,
  DAY,
  enrol,
  finding,
  fixture,
  ids,
  join,
  mint,
  newKeys,
  PASSWORD,
  posture,
  setupSecurityPostureFixture,
  webhook,
} from './security-posture.fixtures';

setupSecurityPostureFixture();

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
