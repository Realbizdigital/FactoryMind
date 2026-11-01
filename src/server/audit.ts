import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

/**
 * The person acting during a request. In a shared workspace records belong to the owner,
 * so this is how the audit log tells which member made a change.
 */
const acting = new AsyncLocalStorage<{ actorId: string }>();
export function runAsActor<T>(actorId: string, work: () => T) {
  return acting.run({ actorId }, work);
}
export function currentActor() {
  return acting.getStore()?.actorId ?? null;
}
/** Start work that outlives the request (timers, background loops) with no actor. */
export function withoutActor<T>(work: () => T) {
  return acting.exit(work);
}

type AuditListener = (
  db: DatabaseSync,
  userId: string,
  event: string,
  resourceId: string | null,
  now: number
) => void;
const listeners: AuditListener[] = [];

/**
 * Run `listener` for every audit event inside the transaction that records it, so work it
 * queues (such as webhook deliveries) commits or rolls back with the change itself.
 */
export function onAudit(listener: AuditListener) {
  if (!listeners.includes(listener)) listeners.push(listener);
}

export function audit(
  db: DatabaseSync,
  userId: string,
  event: string,
  resourceId: string | null,
  metadata: Record<string, string | number | boolean | null> = {},
  now = Date.now()
) {
  const acting = currentActor();
  // Only recorded when someone other than the owner acted.
  const actorId = acting && acting !== userId ? acting : null;
  const metadataJson = JSON.stringify(metadata);
  const createdAt = new Date(now).toISOString();
  const head = chainHead(db, userId);
  const seq = head.seq + 1;
  db.prepare(
    'INSERT INTO audit_events (id, user_id, event, resource_id, metadata_json, created_at, actor_id, seq, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    randomUUID(),
    userId,
    event,
    resourceId,
    metadataJson,
    createdAt,
    actorId,
    seq,
    head.hash,
    linkHash(head.hash, {
      seq,
      userId,
      event,
      resourceId,
      metadataJson,
      createdAt,
      actorId,
    })
  );
  for (const listener of listeners)
    listener(db, userId, event, resourceId, now);
}

/**
 * Every account's audit events form a hash chain: each event stores the hash of the one
 * before it and a SHA-256 over its own fields plus that link. Changing, inserting or
 * removing an earlier event breaks every later link. Events recorded before the chain
 * existed carry no hash and are reported separately.
 */
export const GENESIS_HASH = 'genesis';
type Link = {
  seq: number;
  userId: string;
  event: string;
  resourceId: string | null;
  metadataJson: string;
  createdAt: string;
  actorId: string | null;
};
export function linkHash(previous: string, link: Link) {
  return createHash('sha256')
    .update(previous)
    .update('\n')
    .update(
      JSON.stringify([
        link.seq,
        link.userId,
        link.event,
        link.resourceId,
        link.metadataJson,
        link.createdAt,
        link.actorId,
      ])
    )
    .digest('hex');
}
/** The newest link of an account's chain, or its pruning anchor, or the genesis. */
function chainHead(db: DatabaseSync, userId: string) {
  const last = db
    .prepare(
      'SELECT seq, hash FROM audit_events WHERE user_id = ? AND seq IS NOT NULL ORDER BY seq DESC LIMIT 1'
    )
    .get(userId);
  if (last) return { seq: Number(last.seq), hash: String(last.hash) };
  const anchor = db
    .prepare('SELECT seq, hash FROM audit_anchors WHERE user_id = ?')
    .get(userId);
  return anchor
    ? { seq: Number(anchor.seq), hash: String(anchor.hash) }
    : { seq: 0, hash: GENESIS_HASH };
}

export type ChainProblem = {
  seq: number;
  reason: 'missing' | 'altered' | 'relinked';
};
/**
 * Recompute an account's chain from its anchor. Reports the first event that is missing
 * (a gap in the sequence), altered (its content no longer matches its hash) or relinked
 * (it no longer points at its predecessor), and the head to compare with a copy kept
 * outside the database: truncating the newest events is only visible that way.
 */
export function verifyAuditChain(db: DatabaseSync, userId: string) {
  const anchor = db
    .prepare('SELECT seq, hash FROM audit_anchors WHERE user_id = ?')
    .get(userId);
  let expected = anchor ? Number(anchor.seq) + 1 : 1;
  let previous = anchor ? String(anchor.hash) : GENESIS_HASH;
  let checked = 0;
  let problem: ChainProblem | null = null;
  const page = db.prepare(
    'SELECT * FROM audit_events WHERE user_id = ? AND seq IS NOT NULL AND seq >= ? ORDER BY seq LIMIT 5000'
  );
  scan: for (;;) {
    const rows = page.all(userId, expected);
    if (!rows.length) break;
    for (const row of rows) {
      const seq = Number(row.seq);
      if (seq !== expected) {
        problem = { seq: expected, reason: 'missing' };
        break scan;
      }
      if (String(row.prev_hash) !== previous) {
        problem = { seq, reason: 'relinked' };
        break scan;
      }
      const hash = linkHash(previous, {
        seq,
        userId,
        event: String(row.event),
        resourceId: row.resource_id === null ? null : String(row.resource_id),
        metadataJson: String(row.metadata_json),
        createdAt: String(row.created_at),
        actorId: row.actor_id === null ? null : String(row.actor_id),
      });
      if (hash !== String(row.hash)) {
        problem = { seq, reason: 'altered' };
        break scan;
      }
      previous = hash;
      expected += 1;
      checked += 1;
    }
  }
  const unchained = Number(
    db
      .prepare(
        'SELECT count(*) AS total FROM audit_events WHERE user_id = ? AND seq IS NULL'
      )
      .get(userId)!.total
  );
  return {
    verified: problem === null,
    checked,
    anchor: anchor
      ? { seq: Number(anchor.seq), hash: String(anchor.hash) }
      : null,
    head: problem ? null : { seq: expected - 1, hash: previous },
    problem,
    unchainedEvents: unchained,
  };
}
