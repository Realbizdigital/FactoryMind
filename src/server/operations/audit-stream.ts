import type { DatabaseSync } from 'node:sqlite';
import { transaction } from '../database';
import type { AuditView } from '../teams';
import { auditEventMatches } from './summary';

/** An audit event with every field its hash covers. */
export type AuditStreamEvent = {
  seq: number;
  id: string;
  accountId: string;
  event: string;
  resourceId: string | null;
  metadata: Record<string, unknown>;
  /** The text the hash covers: serialising `metadata` again need not reproduce it. */
  metadataJson: string;
  createdAt: string;
  actorId: string | null;
  /** The acting member's current name, which the hash does not cover. */
  actorName: string | null;
  prevHash: string | null;
  hash: string | null;
};
/**
 * Chain positions the stream does not show: removed by retention pruning, up to the
 * account's anchor, or withheld from the caller. `hash` is the link of the last position
 * when the caller sees hashes, so the event after the gap can still be linked to it.
 */
export type AuditStreamGap = {
  seq: number;
  throughSeq: number;
  gap: 'pruned' | 'withheld';
  hash: string | null;
};
export type AuditStreamRecord = AuditStreamEvent | AuditStreamGap;
export type AuditStreamPage = {
  items: AuditStreamRecord[];
  /** The last position this page covers: the `after` of the next request. */
  next: number;
  /** The newest position of the chain, its anchor once everything was pruned, or 0. */
  head: number;
};

export function isAuditStreamGap(
  record: AuditStreamRecord
): record is AuditStreamGap {
  return 'gap' in record;
}

function streamEvent(
  row: Record<string, unknown>,
  accountId: string,
  view: AuditView
): AuditStreamEvent {
  const metadataJson = String(row.metadata_json);
  return {
    seq: Number(row.seq),
    id: String(row.id),
    accountId,
    event: String(row.event),
    resourceId: row.resource_id === null ? null : String(row.resource_id),
    metadata: JSON.parse(metadataJson),
    metadataJson,
    createdAt: String(row.created_at),
    actorId: row.actor_id === null ? null : String(row.actor_id),
    actorName: row.actor_name === null ? null : String(row.actor_name),
    prevHash: view.chainHashes ? String(row.prev_hash) : null,
    hash: view.chainHashes ? String(row.hash) : null,
  };
}

/**
 * Read an account's audit chain in sequence order, after position `after`. Every position
 * from `after + 1` to `next` is covered exactly once, by an event or a gap, so a collector
 * can tell the positions it may not see from positions that are gone: a sequence number
 * skipped without a gap was deleted. At most `limit` stored positions are read, plus a
 * pruned gap when `after` lies before the anchor. Events recorded before the chain existed
 * have no position and are not streamed. One transaction keeps the anchor, the events and
 * the head consistent while a prune runs from the command line.
 */
export function readAuditStream(
  db: DatabaseSync,
  userId: string,
  page: { after: number; limit: number },
  view: AuditView
): AuditStreamPage {
  return transaction(db, () => {
    const items: AuditStreamRecord[] = [];
    const anchor = db
      .prepare('SELECT seq, hash FROM audit_anchors WHERE user_id = ?')
      .get(userId);
    const anchorSeq = anchor ? Number(anchor.seq) : 0;
    if (anchorSeq > page.after)
      items.push({
        seq: page.after + 1,
        throughSeq: anchorSeq,
        gap: 'pruned',
        hash: view.chainHashes ? String(anchor!.hash) : null,
      });
    const hidden = auditEventMatches(view.hiddenEvents);
    const rows = db
      .prepare(
        `SELECT e.seq, e.id, e.event, e.resource_id, e.metadata_json, e.created_at, e.actor_id, e.prev_hash, e.hash, ${hidden.sql} AS withheld, u.name AS actor_name FROM audit_events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.user_id = ? AND e.seq IS NOT NULL AND e.seq > ? ORDER BY e.seq LIMIT ?`
      )
      .all(
        ...hidden.values,
        userId,
        Math.max(page.after, anchorSeq),
        page.limit
      );
    for (const row of rows) {
      const seq = Number(row.seq);
      if (Number(row.withheld) !== 1) {
        items.push(streamEvent(row, userId, view));
        continue;
      }
      const hash = view.chainHashes ? String(row.hash) : null;
      const last = items.at(-1);
      // A run of withheld events is one gap, but never across a missing position.
      if (
        last &&
        isAuditStreamGap(last) &&
        last.gap === 'withheld' &&
        last.throughSeq === seq - 1
      ) {
        last.throughSeq = seq;
        last.hash = hash;
      } else items.push({ seq, throughSeq: seq, gap: 'withheld', hash });
    }
    const newest = db
      .prepare(
        'SELECT max(seq) AS seq FROM audit_events WHERE user_id = ? AND seq IS NOT NULL'
      )
      .get(userId)!.seq;
    const last = items.at(-1);
    return {
      items,
      next: !last
        ? page.after
        : isAuditStreamGap(last)
          ? last.throughSeq
          : last.seq,
      head: Math.max(Number(newest ?? 0), anchorSeq),
    };
  });
}
