// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { pruneDatabase } from './database';
import { audit, GENESIS_HASH, linkHash, verifyAuditChain } from './audit';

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
    expect(chain()).toMatchObject({
      verified: true,
      checked: 2,
      anchor: { seq: 3 },
      head: { seq: 5 },
    });
    // A later prune moves the anchor forward without breaking the chain.
    record();
    fixture.advance(91 * 86400000);
    record();
    pruneDatabase(fixture.db, fixture.now(), 90);
    expect(chain()).toMatchObject({
      verified: true,
      checked: 1,
      anchor: { seq: 6 },
      head: { seq: 7 },
    });
    // Deleting the oldest remaining event is not mistaken for pruning.
    record();
    fixture.db
      .prepare('DELETE FROM audit_events WHERE user_id = ? AND seq = 7')
      .run(fixture.alice.id);
    expect(chain().problem).toEqual({ seq: 7, reason: 'missing' });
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
