// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { audit, verifyAuditChain } from './audit';
import { pruneDatabase } from './database';
import {
  isAuditStreamGap,
  type AuditStreamEvent,
  type AuditStreamRecord,
} from './operations';
import manifest from '../../package.json';
import {
  DAY,
  fixture,
  positions,
  record,
  setupAuditStreamFixture,
} from './audit-stream.fixtures';

setupAuditStreamFixture();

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
