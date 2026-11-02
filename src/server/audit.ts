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

type AuditMetadata = Record<string, string | number | boolean | null>;
type AuditListener = (
  db: DatabaseSync,
  userId: string,
  event: string,
  resourceId: string | null,
  now: number,
  metadata: AuditMetadata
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
  metadata: AuditMetadata = {},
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
    listener(db, userId, event, resourceId, now, metadata);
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
  reason: 'missing' | 'altered' | 'relinked' | 'unattested_anchor';
};
export type ChainReport = {
  verified: boolean;
  checked: number;
  anchor: { seq: number; hash: string } | null;
  head: { seq: number; hash: string } | null;
  problem: ChainProblem | null;
  unchainedEvents: number;
};
/** The event every prune appends to the chain, naming the anchor it left behind. */
export const PRUNE_EVENT = 'audit.pruned';

/**
 * An event's metadata for a caller who may not see chain hashes: the anchorHash a prune
 * record names is a chain hash like any other.
 */
export function metadataWithoutHashes(
  event: string,
  metadata: Record<string, unknown>
) {
  if (event !== PRUNE_EVENT || !('anchorHash' in metadata)) return metadata;
  const shown = { ...metadata };
  delete shown.anchorHash;
  return shown;
}

/** A verification report for a caller who may not see chain hashes: positions only. */
export function reportWithoutHashes(report: ChainReport) {
  const position = (link: { seq: number } | null) =>
    link && { seq: link.seq, hash: null };
  return {
    ...report,
    anchor: position(report.anchor),
    head: position(report.head),
  };
}

function anchorOf(db: DatabaseSync, userId: string) {
  const row = db
    .prepare('SELECT seq, hash FROM audit_anchors WHERE user_id = ?')
    .get(userId);
  return row ? { seq: Number(row.seq), hash: String(row.hash) } : null;
}

/**
 * Recompute an account's chain from its anchor, pausing (yielding) after each page. Reports
 * the first event that is missing (a gap in the sequence), altered (its content no longer
 * matches its hash) or relinked (it no longer points at its predecessor), and an anchor
 * that no `audit.pruned` event in the chain vouches for: moving the anchor and deleting
 * the events before it is not mistaken for retention. Returns the head to compare with a
 * copy kept outside the database: truncating the newest events is only visible that way.
 */
function* walkChain(
  db: DatabaseSync,
  userId: string
): Generator<undefined, ChainReport> {
  const anchor = anchorOf(db, userId);
  let expected = anchor ? anchor.seq + 1 : 1;
  let previous = anchor ? anchor.hash : GENESIS_HASH;
  let checked = 0;
  let problem: ChainProblem | null = null;
  let attested: { seq: number; hash: string } | null = null;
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
      const metadataJson = String(row.metadata_json);
      const hash = linkHash(previous, {
        seq,
        userId,
        event: String(row.event),
        resourceId: row.resource_id === null ? null : String(row.resource_id),
        metadataJson,
        createdAt: String(row.created_at),
        actorId: row.actor_id === null ? null : String(row.actor_id),
      });
      if (hash !== String(row.hash)) {
        problem = { seq, reason: 'altered' };
        break scan;
      }
      if (String(row.event) === PRUNE_EVENT) {
        const metadata = JSON.parse(metadataJson);
        attested = {
          seq: Number(metadata.throughSeq),
          hash: String(metadata.anchorHash),
        };
      }
      previous = hash;
      expected += 1;
      checked += 1;
    }
    yield;
  }
  // The newest prune record must name the anchor in use.
  if (
    !problem &&
    anchor &&
    (attested?.seq !== anchor.seq || attested.hash !== anchor.hash)
  )
    problem = { seq: anchor.seq, reason: 'unattested_anchor' };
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
    anchor,
    head: problem ? null : { seq: expected - 1, hash: previous },
    problem,
    unchainedEvents: unchained,
  };
}

/** Verify an account's chain in one go (command-line tools and tests). */
export function verifyAuditChain(db: DatabaseSync, userId: string) {
  const walk = walkChain(db, userId);
  for (;;) {
    const step = walk.next();
    if (step.done) return step.value;
  }
}

/**
 * Verifications per caller (an API token, or a signed-in person in any workspace) and hour.
 * Each walks the workspace's whole chain, so it is budgeted apart from the API's
 * per-request limit, and per caller so that no member can use up the owner's.
 */
export const AUDIT_VERIFY_RATE = { maximum: 20, windowMs: 3600000 };
/**
 * Verifications per workspace and hour from every caller together, since each one walks
 * the same chain. Four callers' budgets, so no one member or token can reach it.
 */
export const AUDIT_VERIFY_WORKSPACE_RATE = { maximum: 80, windowMs: 3600000 };

/**
 * Verify without holding the event loop: the server yields between pages of 5000 events,
 * so a long chain does not stall other requests. A prune that runs meanwhile can remove
 * rows ahead of the walk; when the anchor moved during a failed run, it runs once more.
 */
export async function verifyAuditChainInBackground(
  db: DatabaseSync,
  userId: string
) {
  for (let attempt = 0; ; attempt += 1) {
    const before = anchorOf(db, userId);
    const walk = walkChain(db, userId);
    let step = walk.next();
    while (!step.done) {
      await new Promise((resolve) => setImmediate(resolve));
      step = walk.next();
    }
    if (
      step.value.verified ||
      attempt > 0 ||
      anchorOf(db, userId)?.seq === before?.seq
    )
      return step.value;
  }
}
