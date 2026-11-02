import type { DatabaseSync } from 'node:sqlite';
import { cefLine, type CefField } from '@/lib/cef';
import { metadataWithoutHashes } from '../audit';
import { transaction } from '../database';
import type { AuditView } from '../teams';
import { auditEventMatches } from './summary';

/**
 * Pages per minute for each caller, an API token or a signed-in person, so a member who
 * polls the stream cannot hold up the owner's collector. A page is one indexed read of at
 * most 1000 positions; at this rate a collector catches up 30,000 events a minute.
 */
export const AUDIT_STREAM_RATE = { maximum: 30, windowMs: 60000 };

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
  const event = String(row.event);
  const stored = String(row.metadata_json);
  // Without hashes nothing needs the hashed text, and a prune record's must lose its hash.
  const metadata = view.chainHashes
    ? JSON.parse(stored)
    : metadataWithoutHashes(event, JSON.parse(stored));
  return {
    seq: Number(row.seq),
    id: String(row.id),
    accountId,
    event,
    resourceId: row.resource_id === null ? null : String(row.resource_id),
    metadata,
    metadataJson: view.chainHashes ? stored : JSON.stringify(metadata),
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

/** One JSON record per line, as SIEM shippers read files and HTTP inputs. */
export function auditStreamNdjson(page: AuditStreamPage) {
  return page.items.map((item) => JSON.stringify(item) + '\n').join('');
}

/**
 * Changes to credentials, access and the audit log itself rank Medium (5) in a SIEM and
 * operational records Low (3); a SIEM's own rules can raise particular events further.
 */
const SECURITY_EVENT_PREFIXES = [
  'account.',
  'api_token.',
  'mfa.',
  'session.',
  'webhook.',
  'team.',
  'audit.',
];
function severity(event: string) {
  return SECURITY_EVENT_PREFIXES.some((prefix) => event.startsWith(prefix))
    ? 5
    : 3;
}
/** A custom CEF field with its label, or nothing when there is no value. */
function labelled(
  key: string,
  label: string,
  value: string | number | null
): CefField[] {
  return value === null
    ? []
    : [
        [key + 'Label', label],
        [key, value],
      ];
}

/**
 * The page as CEF lines for SIEMs that expect them. The event name is the class ID and
 * the name; the acting member is the source user and the account the destination user.
 * Sequence numbers and hashes travel in labelled custom fields (cn1 seq, cn2 throughSeq,
 * cs1 resourceId, cs2 metadata, cs3 prevHash, cs4 hash, cs5 gap), so the chain can still
 * be checked from what the SIEM stored.
 */
export function auditStreamCef(
  page: AuditStreamPage,
  source: { accountId: string; version: string }
) {
  const product = {
    vendor: 'FactoryMind',
    product: 'FactoryMind',
    version: source.version,
  };
  return page.items
    .map((item) => {
      if (isAuditStreamGap(item))
        return cefLine(
          {
            ...product,
            classId: 'audit_stream.' + item.gap,
            name: `Audit events ${item.gap}`,
            severity: 3,
          },
          [
            ['duid', source.accountId],
            ...labelled('cn1', 'seq', item.seq),
            ...labelled('cn2', 'throughSeq', item.throughSeq),
            ...labelled('cs4', 'hash', item.hash),
            ...labelled('cs5', 'gap', item.gap),
          ]
        );
      return cefLine(
        {
          ...product,
          classId: item.event,
          name: item.event,
          severity: severity(item.event),
        },
        [
          ['rt', Date.parse(item.createdAt)],
          ['externalId', item.id],
          ['duid', item.accountId],
          ['suid', item.actorId],
          ['suser', item.actorName],
          ...labelled('cn1', 'seq', item.seq),
          ...labelled('cs1', 'resourceId', item.resourceId),
          ...labelled('cs2', 'metadata', item.metadataJson),
          ...labelled('cs3', 'prevHash', item.prevHash),
          ...labelled('cs4', 'hash', item.hash),
        ]
      );
    })
    .map((line) => line + '\n')
    .join('');
}
