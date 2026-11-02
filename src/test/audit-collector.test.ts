// @vitest-environment node
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import {
  audit,
  linkHash as serverLinkHash,
  verifyAuditChain,
} from '@/server/audit';
import { pruneDatabase } from '@/server/database';
import { readAuditStream } from '@/server/operations';
import { auditView } from '@/server/teams';
import {
  collect,
  initialState,
  linkHash,
  main,
  streamOrigin,
  verifyPage,
} from '../../scripts/audit-collector.mjs';

const DAY = 86400000;
type State = ReturnType<typeof initialState>;

let fixture: Awaited<ReturnType<typeof backendFixture>>;
let secret: string;
async function mint(cookie = fixture.alice.cookie, scopes = ['audit:read']) {
  const response = await fixture.request('/auth/tokens', {
    method: 'POST',
    cookie,
    body: {
      name: 'SIEM collector',
      password: 'Test-only-password-2026',
      scopes,
      expiresInDays: 90,
    },
  });
  expect(response.status).toBe(201);
  return (await response.json()).data.secret as string;
}
beforeEach(async () => {
  fixture = await backendFixture();
  secret = await mint();
});
afterEach(() => fixture.db.close());

const serve = (url: RequestInfo | URL, init?: RequestInit) =>
  fixture.api(new Request(url, init));
function record(
  event = 'asset.updated',
  metadata: Record<string, string | number | boolean | null> = {},
  userId = fixture.alice.id
) {
  fixture.advance(1000);
  audit(fixture.db, userId, event, null, metadata, fixture.now());
}
async function run(state: State = initialState(), token = secret) {
  const written: { seq: number; event?: string; gap?: string }[] = [];
  const save = vi.fn();
  const result = await collect({
    origin: fixture.config.origin,
    token,
    state,
    fetch: serve,
    // Waiting for the rate limit moves the fixture's clock instead.
    sleep: async (milliseconds: number) => fixture.advance(milliseconds),
    write: (records: typeof written) => written.push(...records),
    save,
  });
  expect(save).toHaveBeenLastCalledWith(result.state);
  return { ...result, written };
}
const row = (seq: number) =>
  fixture.db
    .prepare('SELECT * FROM audit_events WHERE user_id = ? AND seq = ?')
    .get(fixture.alice.id, seq)!;
const head = () => verifyAuditChain(fixture.db, fixture.alice.id).head!;
const newest = () =>
  Number(
    fixture.db
      .prepare('SELECT max(seq) AS seq FROM audit_events WHERE user_id = ?')
      .get(fixture.alice.id)!.seq
  );
/** Rehash the events from `seq` to `through`, as someone with database access could. */
function rehash(seq: number, through = newest()) {
  for (let current = seq; current <= through; current += 1) {
    const value = row(current);
    const previous =
      current === seq ? String(value.prev_hash) : String(row(current - 1).hash);
    fixture.db
      .prepare(
        'UPDATE audit_events SET prev_hash = ?, hash = ? WHERE user_id = ? AND seq = ?'
      )
      .run(
        previous,
        serverLinkHash(previous, {
          seq: current,
          userId: fixture.alice.id,
          event: String(value.event),
          resourceId:
            value.resource_id === null ? null : String(value.resource_id),
          metadataJson: String(value.metadata_json),
          createdAt: String(value.created_at),
          actorId: value.actor_id === null ? null : String(value.actor_id),
        }),
        fixture.alice.id,
        current
      );
  }
}

describe('audit collector', () => {
  it('computes hashes exactly as the server does', () => {
    const event = {
      seq: 7,
      accountId: fixture.alice.id,
      event: 'work_order.created',
      resourceId: null,
      metadataJson: '{"title":"Kühler \\"A\\"\\nzwei","count":3}',
      createdAt: '2026-10-28T10:00:00.123Z',
      actorId: fixture.bob.id,
    };
    expect(linkHash('genesis', event)).toBe(
      serverLinkHash('genesis', { ...event, userId: event.accountId })
    );
  });

  it('collects the chain, verifies it and resumes from its state', async () => {
    for (let index = 0; index < 3; index += 1) record();
    const first = await run();
    expect(first.problem).toBeNull();
    expect(first.collected).toBe(4);
    expect(first.written.map((item) => item.event)).toEqual([
      'api_token.created',
      'asset.updated',
      'asset.updated',
      'asset.updated',
    ]);
    expect(first.state).toEqual({
      accountId: fixture.alice.id,
      next: 4,
      hash: head().hash,
      anchor: null,
    });
    record('asset.created');
    const second = await run(first.state);
    expect(second.written.map((item) => item.seq)).toEqual([5]);
    expect(second.state.hash).toBe(head().hash);
    expect((await run(second.state)).written).toEqual([]);
  });

  it('pages through a long chain and waits out the rate limit', async () => {
    for (let index = 0; index < 1200; index += 1) record();
    const limited = vi.fn(serve);
    limited.mockResolvedValueOnce(
      new Response('{}', { status: 429, headers: { 'Retry-After': '7' } })
    );
    const sleep = vi.fn(async () => {});
    const written: unknown[] = [];
    const result = await collect({
      origin: fixture.config.origin,
      token: secret,
      state: initialState(),
      fetch: limited,
      sleep,
      write: (records: unknown[]) => written.push(...records),
      save: () => {},
    });
    expect(result).toMatchObject({
      problem: null,
      collected: 1201,
      head: 1201,
    });
    expect(written).toHaveLength(1201);
    expect(sleep).toHaveBeenCalledWith(7000);
    expect(limited).toHaveBeenCalledTimes(3);
    // A server that keeps refusing ends the run.
    const refusing = vi.fn(
      async () => new Response('{}', { status: 429, headers: {} })
    );
    await expect(
      collect({
        origin: fixture.config.origin,
        token: secret,
        state: result.state,
        fetch: refusing,
        sleep,
        write: () => {},
        save: () => {},
      })
    ).rejects.toThrow(/^The server answered 429$/);
    expect(refusing).toHaveBeenCalledTimes(6);
  });

  it('finds events altered, relinked or deleted before it read them', async () => {
    for (let index = 0; index < 5; index += 1) record();
    fixture.db
      .prepare(
        'UPDATE audit_events SET metadata_json = \'{"forged":true}\' WHERE user_id = ? AND seq = 4'
      )
      .run(fixture.alice.id);
    const altered = await run();
    expect(altered.problem).toEqual({ seq: 4, reason: 'altered' });
    expect(altered.written.map((item) => item.seq)).toEqual([1, 2, 3]);
    expect(altered.state.next).toBe(3);
    // Rehashing the forged event alone breaks the link from the event after it.
    rehash(4, 4);
    const relinked = await run(altered.state);
    expect(relinked.problem).toEqual({ seq: 5, reason: 'relinked' });
    expect(relinked.written.map((item) => item.seq)).toEqual([4]);
    fixture.db
      .prepare('DELETE FROM audit_events WHERE user_id = ? AND seq = 4')
      .run(fixture.alice.id);
    expect((await run(altered.state)).problem).toEqual({
      seq: 4,
      reason: 'missing',
    });
  });

  it('notices history rewritten or truncated after it was read', async () => {
    for (let index = 0; index < 4; index += 1) record();
    const read = await run();
    // Rewriting an event already collected and rehashing everything after it
    // cannot reproduce the hash the collector kept.
    fixture.db
      .prepare(
        'UPDATE audit_events SET metadata_json = \'{"forged":true}\' WHERE user_id = ? AND seq = 2'
      )
      .run(fixture.alice.id);
    rehash(2);
    expect(verifyAuditChain(fixture.db, fixture.alice.id).verified).toBe(true);
    record();
    expect((await run(read.state)).problem).toEqual({
      seq: 6,
      reason: 'relinked',
    });
    // Removing the newest events the collector already holds.
    fixture.db
      .prepare('DELETE FROM audit_events WHERE user_id = ? AND seq >= 4')
      .run(fixture.alice.id);
    const truncated = await run(read.state);
    expect(truncated.problem).toEqual({ seq: 4, reason: 'truncated' });
    expect(truncated.state).toEqual(read.state);
  });

  it('starts from the anchor of a pruned chain that a prune vouches for', async () => {
    for (let index = 0; index < 3; index += 1) record();
    const early = await run();
    fixture.advance(100 * DAY);
    fixture.db
      .prepare('UPDATE api_tokens SET expires_ms = ?')
      .run(fixture.now() + 30 * DAY);
    record();
    pruneDatabase(fixture.db, fixture.now(), 90);
    const fresh = await run();
    expect(fresh.problem).toBeNull();
    expect(fresh.written).toMatchObject([
      { seq: 1, throughSeq: 4, gap: 'pruned', hash: early.state.hash },
      { seq: 5, event: 'asset.updated' },
      { seq: 6, event: 'audit.pruned' },
    ]);
    expect(fresh.state).toMatchObject({ next: 6, anchor: null });
    // A collector that kept up reads on without a gap; one that was stopped for
    // longer than the retention window has lost events.
    expect((await run(early.state)).problem).toBeNull();
    expect((await run({ ...early.state, next: 2 })).problem).toEqual({
      seq: 3,
      reason: 'pruned',
    });
  });

  it('refuses an anchor no prune vouches for once it catches up', async () => {
    for (let index = 0; index < 4; index += 1) record();
    // Recent events deleted behind a hand-made anchor look like retention.
    fixture.db
      .prepare(
        'INSERT INTO audit_anchors (user_id, seq, hash, updated_at) VALUES (?, 3, ?, ?)'
      )
      .run(fixture.alice.id, String(row(3).hash), new Date().toISOString());
    fixture.db
      .prepare('DELETE FROM audit_events WHERE user_id = ? AND seq <= 3')
      .run(fixture.alice.id);
    const result = await run();
    expect(result.problem).toEqual({ seq: 3, reason: 'unattested_anchor' });
    expect(result.state).toMatchObject({ next: 5, anchor: { seq: 3 } });
    // A prune record naming that position with another hash is caught where it stands.
    record('audit.pruned', { throughSeq: 3, anchorHash: 'f'.repeat(64) });
    expect((await run(result.state)).problem).toEqual({
      seq: 3,
      reason: 'unattested_anchor',
    });
  });

  it('checks only positions in a member’s view, which has no hashes', () => {
    record('asset.created');
    record('session.created');
    record('mfa.enabled');
    record('asset.updated');
    const view = (after: number) =>
      readAuditStream(
        fixture.db,
        fixture.alice.id,
        { after, limit: 1000 },
        auditView('planner')
      );
    const shown = verifyPage(initialState(), view(0));
    expect(shown.problem).toBeNull();
    expect(shown.state).toMatchObject({ next: 5, hash: null });
    fixture.db
      .prepare('DELETE FROM audit_events WHERE user_id = ? AND seq = 3')
      .run(fixture.alice.id);
    expect(verifyPage(initialState(), view(0)).problem).toEqual({
      seq: 3,
      reason: 'missing',
    });
  });

  it('refuses records of another account on the same state', async () => {
    for (let index = 0; index < 3; index += 1) record();
    const alice = await run();
    const bobs = await mint(fixture.bob.cookie);
    for (let index = 0; index < 6; index += 1)
      record('asset.updated', {}, fixture.bob.id);
    expect((await run(alice.state, bobs)).problem).toEqual({
      seq: 5,
      reason: 'account_changed',
    });
    expect(
      verifyPage(alice.state, { items: [], next: 9, head: 9 }).problem
    ).toEqual({ seq: 5, reason: 'missing' });
  });

  it('verifies the worked example of the API reference', () => {
    const reference = readFileSync('docs/API.md', 'utf8');
    const section = reference.slice(
      reference.indexOf('## Audit collector example')
    );
    const page = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(section)![1]).data;
    const result = verifyPage(initialState(), page);
    expect(result.problem).toBeNull();
    expect(result.state).toEqual({
      accountId: page.items[1].accountId,
      next: 43,
      hash: page.items[2].hash,
      anchor: { seq: 41, hash: page.items[0].hash },
    });
    expect(section).toContain(
      `.digest('hex'); // '${linkHash(page.items[1].prevHash, page.items[1])}'`
    );
  });

  it('accepts only HTTPS, apart from this machine', () => {
    expect(streamOrigin('https://factorymind.example.com/ignored?x=1')).toBe(
      'https://factorymind.example.com'
    );
    expect(streamOrigin('http://localhost:3000')).toBe('http://localhost:3000');
    expect(streamOrigin('http://127.0.0.1:9002')).toBe('http://127.0.0.1:9002');
    for (const url of ['http://factorymind.example.com', 'ftp://localhost'])
      expect(() => streamOrigin(url)).toThrow('https://');
  });
});

describe('audit collector command', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'factorymind-collector-'));
  });
  afterEach(() => {
    if (
      path.dirname(path.resolve(directory)) !== path.resolve(tmpdir()) ||
      !path.basename(directory).startsWith('factorymind-collector-') ||
      lstatSync(directory).isSymbolicLink()
    )
      throw new Error('Unexpected test directory');
    rmSync(directory, { recursive: true });
  });
  const files = () => ({
    state: path.join(directory, 'state.json'),
    out: path.join(directory, 'audit.ndjson'),
  });
  async function command(
    argv = [
      '--url',
      fixture.config.origin,
      '--state',
      files().state,
      '--out',
      files().out,
    ],
    env: Record<string, string> = { FACTORYMIND_TOKEN: secret }
  ) {
    const log = { log: vi.fn(), error: vi.fn() };
    const code = await main(argv, env, { fetch: serve, log });
    return {
      code,
      message: String(
        log.log.mock.calls[0]?.[0] ?? log.error.mock.calls[0]?.[0]
      ),
    };
  }

  it('appends verified records and keeps its position in the state file', async () => {
    record();
    expect(await command()).toEqual({
      code: 0,
      message: 'Collected 2 events up to position 2 of 2; chain verified.',
    });
    const lines = readFileSync(files().out, 'utf8').trimEnd().split('\n');
    expect(lines.map((line) => JSON.parse(line).seq)).toEqual([1, 2]);
    expect(JSON.parse(readFileSync(files().state, 'utf8'))).toEqual({
      accountId: fixture.alice.id,
      next: 2,
      hash: head().hash,
      anchor: null,
    });
    // Windows has no POSIX permission bits; Node reports 0o666 there.
    if (process.platform !== 'win32') {
      expect(statSync(files().state).mode & 0o777).toBe(0o600);
      expect(statSync(files().out).mode & 0o777).toBe(0o600);
    }
    record();
    expect((await command()).message).toBe(
      'Collected 1 event up to position 3 of 3; chain verified.'
    );
    expect(
      readFileSync(files().out, 'utf8').trimEnd().split('\n')
    ).toHaveLength(3);
  });

  it('exits 1 on a broken chain and 2 on usage or request errors', async () => {
    record();
    fixture.db
      .prepare(
        "UPDATE audit_events SET event = 'x' WHERE user_id = ? AND seq = 2"
      )
      .run(fixture.alice.id);
    expect(await command()).toEqual({
      code: 1,
      message:
        'Audit chain problem at position 2: altered. Collected 1 event up to position 1 of 2; the state stays there.',
    });
    expect((await command(['--url', fixture.config.origin])).code).toBe(2);
    expect((await command(['--state'])).message).toContain('Usage');
    expect((await command(undefined, {})).message).toContain(
      'FACTORYMIND_TOKEN'
    );
    expect(
      (
        await command([
          '--url',
          'http://factorymind.example.com',
          '--state',
          files().state,
          '--out',
          files().out,
        ])
      ).message
    ).toContain('https://');
    writeFileSync(files().state, '{"next":-1}');
    expect((await command()).message).toContain('is not a collector state');
    const unscoped = await mint(fixture.alice.cookie, ['assets:read']);
    writeFileSync(files().state, JSON.stringify(initialState()));
    expect(await command(undefined, { FACTORYMIND_TOKEN: unscoped })).toEqual({
      code: 2,
      message:
        'The server answered 403 INSUFFICIENT_SCOPE: This API token does not permit that operation.',
    });
  });
});
