// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { pruneDatabase } from './database';
import {
  audit,
  AUDIT_VERIFY_RATE,
  GENESIS_HASH,
  linkHash,
  verifyAuditChain,
} from './audit';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
/** Record `count` audit events for Alice by creating assets. */
async function events(count: number) {
  for (let index = 0; index < count; index += 1)
    await data(
      fixture.request('/assets', {
        method: 'POST',
        body: { name: 'Asset ' + index, equipmentType: 'Pump' },
      })
    );
}
const verify = () => data(fixture.request('/audit/verify'));
const row = (seq: number) =>
  fixture.db
    .prepare('SELECT * FROM audit_events WHERE user_id = ? AND seq = ?')
    .get(fixture.alice.id, seq)!;

describe('audit hash chain', () => {
  it('links each account’s events from the genesis and verifies them', async () => {
    await events(3);
    const first = row(1);
    expect(first.prev_hash).toBe(GENESIS_HASH);
    expect(first.hash).toBe(
      linkHash(GENESIS_HASH, {
        seq: 1,
        userId: fixture.alice.id,
        event: String(first.event),
        resourceId: first.resource_id as string,
        metadataJson: String(first.metadata_json),
        createdAt: String(first.created_at),
        actorId: null,
      })
    );
    expect(row(2).prev_hash).toBe(first.hash);
    const result = await verify();
    expect(result).toMatchObject({
      verified: true,
      checked: 3,
      anchor: null,
      problem: null,
      unchainedEvents: 0,
      head: { seq: 3, hash: row(3).hash },
    });
    // Each account has its own chain.
    await data(
      fixture.request('/assets', {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body: { name: 'Bob asset', equipmentType: 'Pump' },
      })
    );
    expect(verifyAuditChain(fixture.db, fixture.bob.id).head?.seq).toBe(1);
  });

  it('pinpoints altered, relinked and deleted events', async () => {
    await events(5);
    fixture.db
      .prepare(
        'UPDATE audit_events SET metadata_json = \'{"forged":true}\' WHERE user_id = ? AND seq = 3'
      )
      .run(fixture.alice.id);
    expect(await verify()).toMatchObject({
      verified: false,
      checked: 2,
      head: null,
      problem: { seq: 3, reason: 'altered' },
    });
    // Recomputing the forged row's own hash still breaks the next link.
    const forged = row(3);
    fixture.db
      .prepare('UPDATE audit_events SET hash = ? WHERE user_id = ? AND seq = 3')
      .run(
        linkHash(String(forged.prev_hash), {
          seq: 3,
          userId: fixture.alice.id,
          event: String(forged.event),
          resourceId: forged.resource_id as string,
          metadataJson: String(forged.metadata_json),
          createdAt: String(forged.created_at),
          actorId: null,
        }),
        fixture.alice.id
      );
    expect((await verify()).problem).toEqual({ seq: 4, reason: 'relinked' });
    fixture.db
      .prepare('DELETE FROM audit_events WHERE user_id = ? AND seq = 3')
      .run(fixture.alice.id);
    expect((await verify()).problem).toEqual({ seq: 3, reason: 'missing' });
  });

  it('survives pruning through an anchor, and new events continue the chain', async () => {
    const record = () =>
      audit(
        fixture.db,
        fixture.alice.id,
        'asset.updated',
        null,
        {},
        fixture.now()
      );
    for (let index = 0; index < 3; index += 1) record();
    fixture.advance(100 * 86400000);
    record();
    record();
    const removed = pruneDatabase(fixture.db, fixture.now(), 90);
    expect(removed.audit).toBe(3);
    const anchor = fixture.db
      .prepare('SELECT seq, hash FROM audit_anchors WHERE user_id = ?')
      .get(fixture.alice.id);
    expect(anchor).toEqual({ seq: 3, hash: expect.any(String) });
    const chain = () => verifyAuditChain(fixture.db, fixture.alice.id);
    // The prune itself is chained, naming the anchor it left behind.
    expect(chain()).toMatchObject({
      verified: true,
      checked: 3,
      anchor: { seq: 3 },
      head: { seq: 6 },
    });
    expect(JSON.parse(String(row(6).metadata_json))).toMatchObject({
      throughSeq: 3,
      anchorHash: anchor!.hash,
      removed: 3,
    });
    expect(row(6).event).toBe('audit.pruned');
    // A later prune moves the anchor forward without breaking the chain.
    record();
    fixture.advance(91 * 86400000);
    record();
    pruneDatabase(fixture.db, fixture.now(), 90);
    expect(chain()).toMatchObject({
      verified: true,
      checked: 2,
      anchor: { seq: 7 },
      head: { seq: 9 },
    });
    // Deleting the oldest remaining event is not mistaken for pruning.
    record();
    fixture.db
      .prepare('DELETE FROM audit_events WHERE user_id = ? AND seq = 8')
      .run(fixture.alice.id);
    expect(chain().problem).toEqual({ seq: 8, reason: 'missing' });
  });

  it('refuses an anchor that no prune vouches for', async () => {
    await events(4);
    // Recent events deleted behind a hand-made anchor look like retention, unless the
    // anchor has to match a chained prune record.
    fixture.db
      .prepare(
        'INSERT INTO audit_anchors (user_id, seq, hash, updated_at) VALUES (?, 2, ?, ?)'
      )
      .run(fixture.alice.id, String(row(2).hash), new Date().toISOString());
    fixture.db
      .prepare('DELETE FROM audit_events WHERE user_id = ? AND seq <= 2')
      .run(fixture.alice.id);
    expect(await verify()).toMatchObject({
      verified: false,
      head: null,
      problem: { seq: 2, reason: 'unattested_anchor' },
    });
    // The same after a real prune: moving its anchor further is still caught.
    fixture.advance(100 * 86400000);
    for (let index = 0; index < 2; index += 1)
      audit(
        fixture.db,
        fixture.alice.id,
        'asset.updated',
        null,
        {},
        fixture.now()
      );
    pruneDatabase(fixture.db, fixture.now(), 90);
    expect(verifyAuditChain(fixture.db, fixture.alice.id).verified).toBe(true);
    const latest = verifyAuditChain(fixture.db, fixture.alice.id).head!;
    fixture.db
      .prepare('UPDATE audit_anchors SET seq = ?, hash = ? WHERE user_id = ?')
      .run(latest.seq - 1, String(row(latest.seq - 1).hash), fixture.alice.id);
    fixture.db
      .prepare('DELETE FROM audit_events WHERE user_id = ? AND seq < ?')
      .run(fixture.alice.id, latest.seq);
    expect(verifyAuditChain(fixture.db, fixture.alice.id).problem).toEqual({
      seq: latest.seq - 1,
      reason: 'unattested_anchor',
    });
  });

  it(`limits each caller to ${AUDIT_VERIFY_RATE.maximum} verifications an hour`, async () => {
    await events(1);
    for (let index = 0; index < AUDIT_VERIFY_RATE.maximum; index += 1)
      await verify();
    expect((await fixture.request('/audit/verify')).status).toBe(429);
  });

  it('reports events recorded before the chain existed', async () => {
    fixture.db
      .prepare(
        "INSERT INTO audit_events (id, user_id, event, resource_id, metadata_json, created_at) VALUES ('legacy', ?, 'asset.created', NULL, '{}', ?)"
      )
      .run(fixture.alice.id, new Date(fixture.now() - 1000).toISOString());
    await events(1);
    expect(await verify()).toMatchObject({
      verified: true,
      checked: 1,
      unchainedEvents: 1,
    });
  });

  it('needs the audit:read scope', async () => {
    const minted = await data(
      fixture.request('/auth/tokens', {
        method: 'POST',
        body: {
          name: 'Reader',
          password: 'Test-only-password-2026',
          scopes: ['assets:read'],
          expiresInDays: 1,
        },
      })
    );
    expect(
      (
        await fixture.request('/audit/verify', {
          cookie: '',
          origin: '',
          headers: { Authorization: 'Bearer ' + minted.secret },
        })
      ).status
    ).toBe(403);
  });
});
