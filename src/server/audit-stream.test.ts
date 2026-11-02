// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { audit, linkHash, runAsActor, verifyAuditChain } from './audit';
import { pruneDatabase } from './database';
import {
  auditStreamCef,
  auditStreamNdjson,
  isAuditStreamGap,
  listAudit,
  readAuditStream,
  type AuditStreamEvent,
  type AuditStreamRecord,
} from './operations';
import { auditView, PERSONAL_AUDIT_EVENTS } from './teams';
import manifest from '../../package.json';

const DAY = 86400000;
const owner = auditView('owner');
const member = auditView('planner');

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
});
afterEach(() => fixture.db.close());

function record(
  event: string,
  metadata: Record<string, string | number | boolean | null> = {},
  userId = fixture.alice.id
) {
  fixture.advance(1000);
  audit(fixture.db, userId, event, null, metadata, fixture.now());
}
const read = (
  after = 0,
  limit = 1000,
  view = owner,
  userId = fixture.alice.id
) => readAuditStream(fixture.db, userId, { after, limit }, view);
const events = (items: AuditStreamRecord[]) =>
  items.filter((item): item is AuditStreamEvent => !isAuditStreamGap(item));
/** The positions a page covers, gap by gap and event by event. */
const positions = (items: AuditStreamRecord[]) =>
  items.flatMap((item) =>
    isAuditStreamGap(item)
      ? Array.from(
          { length: item.throughSeq - item.seq + 1 },
          (_, index) => item.seq + index
        )
      : [item.seq]
  );

describe('audit stream', () => {
  it('reads the chain in sequence order with every field its hash covers', () => {
    record('asset.created', { count: 1 });
    const actor = fixture.bob.id;
    runAsActor(actor, () =>
      record('work_order.created', { priority: 'high', note: 'a=b|c\nd' })
    );
    record('asset.updated');
    const page = read();
    expect(page).toMatchObject({ next: 3, head: 3 });
    const [first, second, third] = events(page.items);
    expect(page.items).toHaveLength(3);
    expect(second).toEqual({
      seq: 2,
      id: expect.any(String),
      accountId: fixture.alice.id,
      event: 'work_order.created',
      resourceId: null,
      metadata: { priority: 'high', note: 'a=b|c\nd' },
      metadataJson: '{"priority":"high","note":"a=b|c\\nd"}',
      createdAt: new Date(fixture.now() - 1000).toISOString(),
      actorId: actor,
      actorName: 'bob',
      prevHash: first.hash,
      hash: third.prevHash,
    });
    // A collector recomputes each hash from the record alone.
    for (const item of [first, second, third])
      expect(
        linkHash(item.prevHash!, {
          seq: item.seq,
          userId: item.accountId,
          event: item.event,
          resourceId: item.resourceId,
          metadataJson: item.metadataJson,
          createdAt: item.createdAt,
          actorId: item.actorId,
        })
      ).toBe(item.hash);
    expect(third.hash).toBe(
      verifyAuditChain(fixture.db, fixture.alice.id).head?.hash
    );
  });

  it('pages by position and resumes after the cursor', () => {
    for (let index = 0; index < 7; index += 1) record('asset.updated');
    const seen: number[] = [];
    let after = 0;
    for (let pages = 0; pages < 10; pages += 1) {
      const page = read(after, 3);
      expect(page.items.length).toBeLessThanOrEqual(3);
      expect(page.head).toBe(7);
      seen.push(...positions(page.items));
      after = page.next;
      if (after === page.head) break;
    }
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7]);
    // At or beyond the head a page is empty and keeps the cursor.
    expect(read(7)).toEqual({ items: [], next: 7, head: 7 });
    expect(read(12)).toEqual({ items: [], next: 12, head: 7 });
  });

  it('starts an empty chain at position 0 and leaves out unchained events', () => {
    expect(read()).toEqual({ items: [], next: 0, head: 0 });
    fixture.db
      .prepare(
        "INSERT INTO audit_events (id, user_id, event, resource_id, metadata_json, created_at) VALUES ('legacy', ?, 'asset.created', NULL, '{}', ?)"
      )
      .run(fixture.alice.id, new Date(fixture.now()).toISOString());
    record('asset.updated');
    expect(positions(read().items)).toEqual([1]);
  });

  it('covers pruned positions with a gap that carries the anchor', () => {
    for (let index = 0; index < 3; index += 1) record('asset.updated');
    fixture.advance(100 * DAY);
    record('asset.updated');
    pruneDatabase(fixture.db, fixture.now(), 90);
    const anchor = fixture.db
      .prepare('SELECT seq, hash FROM audit_anchors WHERE user_id = ?')
      .get(fixture.alice.id)!;
    const page = read();
    expect(page.items[0]).toEqual({
      seq: 1,
      throughSeq: 3,
      gap: 'pruned',
      hash: anchor.hash,
    });
    const [next, prune] = events(page.items);
    expect(next).toMatchObject({ seq: 4, prevHash: anchor.hash });
    expect(prune).toMatchObject({
      seq: 5,
      event: 'audit.pruned',
      metadata: { throughSeq: 3, anchorHash: anchor.hash },
    });
    expect(page).toMatchObject({ next: 5, head: 5 });
    // A cursor inside the pruned range gets only the rest of it; past it, no gap.
    expect(read(2).items[0]).toMatchObject({ seq: 3, throughSeq: 3 });
    expect(positions(read(3).items)).toEqual([4, 5]);
    expect(read(3).items.some(isAuditStreamGap)).toBe(false);
    // A member learns where the anchor is, not its hash.
    expect(read(0, 1000, member).items[0]).toMatchObject({
      gap: 'pruned',
      hash: null,
    });
  });

  it('reports the anchor as the head once every event was pruned', () => {
    record('asset.updated');
    fixture.db
      .prepare('DELETE FROM audit_events WHERE user_id = ?')
      .run(fixture.alice.id);
    fixture.db
      .prepare(
        "INSERT INTO audit_anchors (user_id, seq, hash, updated_at) VALUES (?, 1, 'anchor', ?)"
      )
      .run(fixture.alice.id, new Date(fixture.now()).toISOString());
    expect(read()).toEqual({
      items: [{ seq: 1, throughSeq: 1, gap: 'pruned', hash: 'anchor' }],
      next: 1,
      head: 1,
    });
  });

  it('withholds from members exactly the events the audit log hides from them', () => {
    const names = [
      'account.created',
      'asset.created',
      'session.created',
      'Session.Revoked',
      'mfa.enabled',
      'work_order.created',
      'api_token.created',
      'apiXtoken.created',
      'webhook.deleted',
      'team.member_joined',
      'session.revoked',
      'audit.pruned',
      'accounting.closed',
    ];
    for (const name of names) record(name);
    const shown = read(0, 1000, member);
    const logged = listAudit(fixture.db, fixture.alice.id, 100, 0, member);
    expect(
      events(shown.items)
        .map((item) => item.event)
        .sort()
    ).toEqual(logged.items.map((item) => String(item.event)).sort());
    expect(events(shown.items).map((item) => item.event)).toEqual([
      'asset.created',
      'work_order.created',
      'team.member_joined',
      'audit.pruned',
      'accounting.closed',
    ]);
    // Runs of withheld events are one gap each, and every position is covered once.
    expect(shown.items.filter(isAuditStreamGap)).toEqual([
      { seq: 1, throughSeq: 1, gap: 'withheld', hash: null },
      { seq: 3, throughSeq: 5, gap: 'withheld', hash: null },
      { seq: 7, throughSeq: 9, gap: 'withheld', hash: null },
      { seq: 11, throughSeq: 11, gap: 'withheld', hash: null },
    ]);
    expect(positions(shown.items)).toEqual(names.map((_, index) => index + 1));
    expect(shown).toMatchObject({ next: 13, head: 13 });
    expect(
      events(shown.items).every(
        (item) => item.hash === null && item.prevHash === null
      )
    ).toBe(true);
    // The owner sees every event.
    expect(events(read().items).map((item) => item.event)).toEqual(names);
  });

  it('does not join withheld events across a deleted position', () => {
    for (const name of ['session.created', 'mfa.enabled', 'session.revoked'])
      record(name);
    fixture.db
      .prepare('DELETE FROM audit_events WHERE user_id = ? AND seq = 2')
      .run(fixture.alice.id);
    expect(read(0, 1000, member).items).toEqual([
      { seq: 1, throughSeq: 1, gap: 'withheld', hash: null },
      { seq: 3, throughSeq: 3, gap: 'withheld', hash: null },
    ]);
  });

  it('links a withheld gap to the next event for callers who see hashes', () => {
    record('asset.created');
    record('session.created');
    record('session.revoked');
    record('asset.updated');
    const page = read(0, 1000, {
      hiddenEvents: PERSONAL_AUDIT_EVENTS,
      chainHashes: true,
    });
    const gap = page.items[1];
    expect(gap).toMatchObject({ seq: 2, throughSeq: 3, gap: 'withheld' });
    expect(events(page.items)[1].prevHash).toBe(
      isAuditStreamGap(gap) ? gap.hash : null
    );
  });

  it('reads only the account’s own chain', () => {
    record('asset.created');
    record('asset.created', {}, fixture.bob.id);
    record('asset.updated', {}, fixture.bob.id);
    expect(read()).toMatchObject({ next: 1, head: 1 });
    expect(
      events(read(0, 1000, owner, fixture.bob.id).items).every(
        (item) => item.accountId === fixture.bob.id
      )
    ).toBe(true);
    expect(read(0, 1000, owner, fixture.bob.id).head).toBe(2);
  });
});

describe('audit stream formats', () => {
  const source = () => ({ accountId: fixture.alice.id, version: '0.9.0' });

  it('writes one JSON record per line', () => {
    record('asset.created', { note: 'line\nbreak' });
    record('session.created');
    const page = read(0, 1000, member);
    const text = auditStreamNdjson(page);
    expect(text.endsWith('\n')).toBe(true);
    expect(
      text
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line))
    ).toEqual(page.items);
    expect(auditStreamNdjson(read(2))).toBe('');
  });

  it('writes CEF lines that keep the chain fields', () => {
    record('asset.created');
    runAsActor(fixture.bob.id, () =>
      record('work_order.created', { priority: 'high', note: 'a=b|c\nd' })
    );
    const page = read();
    const [first, second] = events(page.items);
    const lines = auditStreamCef(page, source()).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe('');
    expect(lines[1]).toBe(
      'CEF:0|FactoryMind|FactoryMind|0.9.0|work_order.created|work_order.created|3|' +
        `rt=${Date.parse(second.createdAt)} externalId=${second.id} duid=${fixture.alice.id} suid=${fixture.bob.id} suser=bob ` +
        'cn1Label=seq cn1=2 cs2Label=metadata cs2={"priority":"high","note":"a\\=b|c\\\\nd"} ' +
        `cs3Label=prevHash cs3=${first.hash} cs4Label=hash cs4=${second.hash}`
    );
    // The owner acted: no source user, and no resource to name.
    expect(lines[0]).toContain(`|3|rt=${Date.parse(first.createdAt)} `);
    expect(lines[0]).not.toMatch(/suid=|suser=|cs1=/);
  });

  it('ranks security events above operational ones and marks gaps', () => {
    record('asset.created', {}, fixture.alice.id);
    fixture.db
      .prepare(
        "UPDATE audit_events SET resource_id = 'r-1' WHERE user_id = ? AND seq = 1"
      )
      .run(fixture.alice.id);
    for (const name of [
      'session.created',
      'mfa.disabled',
      'team.member_removed',
    ])
      record(name);
    const owner = auditStreamCef(read(), source()).trimEnd().split('\n');
    expect(owner.map((line) => line.split('|')[6])).toEqual([
      '3',
      '5',
      '5',
      '5',
    ]);
    expect(owner[0]).toContain(' cs1Label=resourceId cs1=r-1 ');
    const shown = auditStreamCef(read(0, 1000, member), source())
      .trimEnd()
      .split('\n');
    expect(shown).toHaveLength(3);
    expect(shown[1]).toBe(
      `CEF:0|FactoryMind|FactoryMind|0.9.0|audit_stream.withheld|Audit events withheld|3|duid=${fixture.alice.id} cn1Label=seq cn1=2 cn2Label=throughSeq cn2=3 cs5Label=gap cs5=withheld`
    );
    expect(shown.join('\n')).not.toMatch(/cs3=|cs4=/);
  });
});

describe('GET /audit/stream', () => {
  const PASSWORD = 'Test-only-password-2026';
  async function data(response: Response | Promise<Response>) {
    const value = await response;
    expect(value.status, await value.clone().text()).toBeLessThan(300);
    return (await value.json()).data;
  }
  const errorOf = async (response: Promise<Response>) => {
    const value = await response;
    return { status: value.status, code: (await value.json()).error?.code };
  };
  async function token(scopes: string[]) {
    const minted = await data(
      fixture.request('/auth/tokens', {
        method: 'POST',
        body: { name: 'SIEM', password: PASSWORD, scopes, expiresInDays: 30 },
      })
    );
    return (path: string) =>
      fixture.request(path, {
        cookie: '',
        origin: '',
        headers: { Authorization: 'Bearer ' + minted.secret },
      });
  }
  /** Bob joins Alice's workspace with `role` and acts in it. */
  async function join(role: string) {
    const invite = await data(
      fixture.request('/account/team/invitations', {
        method: 'POST',
        body: { role },
      })
    );
    const bob = { cookie: fixture.bob.cookie };
    await data(
      fixture.request('/account/memberships/accept', {
        ...bob,
        method: 'POST',
        body: { code: invite.code },
      })
    );
    await data(
      fixture.request('/account/memberships/active', {
        ...bob,
        method: 'POST',
        body: { workspaceId: fixture.alice.id },
      })
    );
    return (path: string) => fixture.request(path, bob);
  }
  const assets = async (count: number) => {
    for (let index = 0; index < count; index += 1)
      await data(
        fixture.request('/assets', {
          method: 'POST',
          body: { name: 'Pump ' + index, equipmentType: 'Pump' },
        })
      );
  };

  it('pages through the chain as JSON with the cursor in headers', async () => {
    await assets(5);
    const seen: number[] = [];
    let after = 0;
    for (let pages = 0; pages < 5; pages += 1) {
      const response = await fixture.request(
        `/audit/stream?after=${after}&limit=2`
      );
      expect(response.headers.get('Content-Type')).toContain(
        'application/json'
      );
      const page = await data(response);
      expect(response.headers.get('X-Audit-Next')).toBe(String(page.next));
      expect(response.headers.get('X-Audit-Head')).toBe('5');
      seen.push(...positions(page.items));
      after = page.next;
      if (after === page.head) break;
    }
    expect(seen).toEqual([1, 2, 3, 4, 5]);
    const page = await data(fixture.request('/audit/stream'));
    expect(page.items).toHaveLength(5);
    expect(page.items[4]).toMatchObject({
      seq: 5,
      event: 'asset.created',
      accountId: fixture.alice.id,
      hash: verifyAuditChain(fixture.db, fixture.alice.id).head!.hash,
    });
  });

  it('answers NDJSON and CEF lines with the same cursor', async () => {
    await assets(2);
    const lines = await fixture.request('/audit/stream?format=ndjson&after=1');
    expect(lines.status).toBe(200);
    expect(lines.headers.get('Content-Type')).toBe(
      'application/x-ndjson; charset=utf-8'
    );
    expect(lines.headers.get('X-Audit-Next')).toBe('2');
    expect(lines.headers.get('X-Audit-Head')).toBe('2');
    const text = await lines.text();
    expect(JSON.parse(text.trimEnd())).toMatchObject({
      seq: 2,
      event: 'asset.created',
    });
    const cef = await fixture.request('/audit/stream?format=cef');
    expect(cef.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    const records = (await cef.text()).trimEnd().split('\n');
    expect(records).toHaveLength(2);
    expect(records[0]).toMatch(
      `CEF:0|FactoryMind|FactoryMind|${manifest.version}|asset.created|asset.created|3|rt=`
    );
    const empty = await fixture.request('/audit/stream?format=ndjson&after=2');
    expect(await empty.text()).toBe('');
    expect(empty.headers.get('X-Audit-Next')).toBe('2');
  });

  it('refuses malformed and unknown parameters', async () => {
    for (const query of [
      'after=-1',
      'after=1.5',
      'after=x',
      'limit=0',
      'limit=1001',
      'format=xml',
      'since=2026-01-01',
    ])
      expect(
        await errorOf(fixture.request('/audit/stream?' + query)),
        query
      ).toEqual({ status: 400, code: 'VALIDATION_ERROR' });
    expect(
      await errorOf(fixture.request('/audit/stream?limit=1&limit=2'))
    ).toEqual({ status: 400, code: 'INVALID_QUERY' });
    expect((await fixture.request('/audit/stream?limit=1000')).status).toBe(
      200
    );
  });

  it('lets an audit:read token follow everything the owner sees', async () => {
    const reader = await token(['audit:read']);
    await assets(1);
    const page = await data(reader('/audit/stream'));
    expect(page.items.map((item: AuditStreamEvent) => item.event)).toEqual([
      'api_token.created',
      'asset.created',
    ]);
    expect(page.items.every((item: AuditStreamEvent) => item.hash)).toBe(true);
    const other = await token(['assets:read']);
    expect(await errorOf(other('/audit/stream'))).toEqual({
      status: 403,
      code: 'INSUFFICIENT_SCOPE',
    });
  });

  it('shows planners the operational history only, without hashes', async () => {
    await assets(1);
    const bob = await join('planner');
    record('session.created');
    await assets(1);
    const page = await data(bob('/audit/stream'));
    expect(
      page.items.map((item: AuditStreamRecord) =>
        isAuditStreamGap(item) ? item.gap : item.event
      )
    ).toEqual([
      'asset.created',
      'team.invitation_created',
      'team.member_joined',
      'withheld',
      'asset.created',
    ]);
    expect(page.items[1]).toMatchObject({ prevHash: null, hash: null });
    expect(page.items[2]).toMatchObject({ actorId: fixture.bob.id });
    expect(page).toMatchObject({ next: 5, head: 5 });
    const cef = await (await bob('/audit/stream?format=cef')).text();
    expect(cef).toContain('audit_stream.withheld');
    expect(cef).not.toMatch(/cs3=|cs4=|session\.created/);
  });

  it('never shows a member a chain hash, in any audit read', async () => {
    // Events from before the retention window, pruned behind an anchor.
    for (let index = 0; index < 3; index += 1)
      audit(
        fixture.db,
        fixture.alice.id,
        'asset.updated',
        null,
        {},
        fixture.now() - 100 * DAY + index
      );
    pruneDatabase(fixture.db, fixture.now(), 90);
    const bob = await join('admin');
    record('session.created');
    await assets(1);
    const hashes = [
      ...fixture.db
        .prepare('SELECT hash, prev_hash FROM audit_events WHERE user_id = ?')
        .all(fixture.alice.id)
        .flatMap((row) => [String(row.hash), String(row.prev_hash)]),
      String(
        fixture.db
          .prepare('SELECT hash FROM audit_anchors WHERE user_id = ?')
          .get(fixture.alice.id)!.hash
      ),
    ];
    expect(hashes.every((hash) => /^[0-9a-f]{64}$/.test(hash))).toBe(true);
    const reads = [
      '/audit?limit=100',
      '/audit/stream',
      '/audit/stream?format=ndjson',
      '/audit/stream?format=cef',
      '/audit/verify',
      '/account/workspace',
    ];
    for (const path of reads) {
      const response = await bob(path);
      expect(response.status, path).toBe(200);
      const text = await response.text();
      expect(
        hashes.filter((hash) => text.includes(hash)),
        path
      ).toEqual([]);
    }
    // Members still read the prune record and verification, without hashes.
    const log = await data(bob('/audit?limit=100'));
    const pruned = log.items.find(
      (item: { event: string }) => item.event === 'audit.pruned'
    );
    expect(pruned.metadata).toEqual({
      throughSeq: 3,
      removed: 3,
      cutoff: expect.any(String),
    });
    const stream = await data(bob('/audit/stream'));
    expect(stream.items[0]).toEqual({
      seq: 1,
      throughSeq: 3,
      gap: 'pruned',
      hash: null,
    });
    expect(JSON.parse(stream.items[1].metadataJson)).toEqual(pruned.metadata);
    expect(await data(bob('/audit/verify'))).toMatchObject({
      verified: true,
      anchor: { seq: 3, hash: null },
      head: { seq: 8, hash: null },
    });
    // The owner sees them, which is what makes the checks above meaningful.
    const owner = await data(fixture.request('/audit/verify'));
    expect(hashes).toContain(owner.head.hash);
    expect(
      JSON.stringify(await data(fixture.request('/audit?limit=100')))
    ).toContain(owner.anchor.hash);
  });

  it('refuses technicians and viewers', async () => {
    const bob = await join('technician');
    expect(await errorOf(bob('/audit/stream'))).toEqual({
      status: 403,
      code: 'ROLE_FORBIDDEN',
    });
  });

  it('streams only the caller’s own account', async () => {
    await assets(2);
    const page = await data(
      fixture.request('/audit/stream', { cookie: fixture.bob.cookie })
    );
    expect(page).toEqual({ items: [], next: 0, head: 0 });
  });

  it('limits each caller to 30 pages a minute', async () => {
    await assets(1);
    const reader = await token(['audit:read']);
    // Refused parameters are checked before the budget.
    expect((await fixture.request('/audit/stream?limit=0')).status).toBe(400);
    for (let index = 0; index < 30; index += 1)
      expect((await fixture.request('/audit/stream')).status).toBe(200);
    const limited = await fixture.request('/audit/stream');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    // The token collects on its own budget.
    expect((await reader('/audit/stream')).status).toBe(200);
    fixture.advance(60000);
    expect((await fixture.request('/audit/stream')).status).toBe(200);
  });
});
