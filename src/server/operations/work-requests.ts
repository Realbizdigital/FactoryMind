import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import type {
  WorkRequestInput,
  workRequestAcceptSchema,
  workRequestDeclineSchema,
  workRequestFiltersSchema,
} from '../contracts';
import { audit } from '../audit';
import { transaction } from '../database';
import { ApiError, notFound, versionConflict } from '../errors';
import { consumeLimits } from '../rate-limit';
import { getAsset } from './assets';
import { getOrder, openOrder, type OrderPriority } from './work-orders';

/**
 * Work requests are the intake step of maintenance. Anyone in a workspace reports a
 * problem; someone who may write work orders accepts it into a work order or declines it
 * with a reason. Requests are never edited or deleted: the decision closes them.
 */
export const OPEN_WORK_REQUEST_LIMIT = 1000;
export const WORK_REQUEST_LIMIT = 10000;
/** Requests one person or API token may submit per hour, in every workspace together. */
export const WORK_REQUEST_RATE = { maximum: 30, windowMs: 3600000 };
/** An open request for the same asset and title reported this recently is a duplicate. */
export const DUPLICATE_WINDOW_MS = 86400000;

export type WorkRequestUrgency = WorkRequestInput['urgency'];
export type WorkRequestStatus = 'open' | 'accepted' | 'declined';
export type WorkRequest = {
  id: string;
  /** Allocated per account in creation order, for example WR-000042. */
  number: string;
  assetId: string | null;
  title: string;
  description: string;
  location: string;
  urgency: WorkRequestUrgency;
  status: WorkRequestStatus;
  /** The member who reported it; null when the workspace owner did. */
  requestedBy: string | null;
  /** Display name of the reporter. Email addresses are never shown. */
  requestedByName: string;
  requestedVia: 'session' | 'api_token';
  /** The owner's API token that submitted it. */
  apiTokenId: string | null;
  workOrderId: string | null;
  /** The reason for a decline, or the triager's note on an accepted request. */
  decisionNote: string;
  /** The member who decided; null when open or decided by the owner. */
  decidedBy: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
};
/**
 * The member acting in the workspace (null for its owner), the API token used, if any,
 * and whether they may read requests (work-orders:read).
 */
export type RequestActor = {
  memberId: string | null;
  tokenId: string | null;
  readsRequests: boolean;
};

const PRIORITY: Record<WorkRequestUrgency, OrderPriority> = {
  low: 'low',
  normal: 'medium',
  urgent: 'high',
};
const URGENCY_ORDER: OrderPriority[] = ['low', 'medium', 'high', 'critical'];
const moreUrgent = (a: OrderPriority, b: OrderPriority) =>
  URGENCY_ORDER.indexOf(a) >= URGENCY_ORDER.indexOf(b) ? a : b;
const SELECT_REQUEST =
  'SELECT r.*, reporter.name AS requested_by_name, decider.name AS decided_by_name FROM work_requests r JOIN users reporter ON reporter.id = coalesce(r.requested_by, r.user_id) LEFT JOIN users decider ON r.decided_at IS NOT NULL AND decider.id = coalesce(r.decided_by, r.user_id)';
const TRIAGE_ORDER =
  "CASE r.urgency WHEN 'urgent' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, r.number";

const requestNumber = (value: number) => 'WR-' + String(value).padStart(6, '0');
const text = (value: unknown) => (value === null ? null : String(value));
/** Case, punctuation and spacing do not make a different problem. */
const titleKey = (title: string) =>
  title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

function workRequest(row: Record<string, unknown>): WorkRequest {
  const via = String(row.requested_via);
  return {
    id: String(row.id),
    number: requestNumber(Number(row.number)),
    assetId: text(row.asset_id),
    title: String(row.title),
    description: String(row.description),
    location: String(row.location),
    urgency: String(row.urgency) as WorkRequestUrgency,
    status: String(row.status) as WorkRequestStatus,
    requestedBy: text(row.requested_by),
    requestedByName: String(row.requested_by_name),
    requestedVia: via === 'session' ? 'session' : 'api_token',
    apiTokenId: via === 'session' ? null : via,
    workOrderId: text(row.work_order_id),
    decisionNote: String(row.decision_note),
    decidedBy: text(row.decided_by),
    decidedByName: text(row.decided_by_name),
    decidedAt: text(row.decided_at),
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function getWorkRequest(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare(SELECT_REQUEST + ' WHERE r.id = ? AND r.user_id = ?')
    .get(id, userId);
  if (!row) throw notFound();
  return workRequest(row);
}

export function listWorkRequests(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof workRequestFiltersSchema>
) {
  const where = ['r.user_id = ?'];
  const args: SQLInputValue[] = [userId];
  if (filters.status === 'decided')
    where.push("r.status IN ('accepted','declined')");
  else if (filters.status) {
    where.push('r.status = ?');
    args.push(filters.status);
  }
  for (const [column, value] of [
    ['r.asset_id', filters.assetId],
    ['r.urgency', filters.urgency],
  ] as const)
    if (value) {
      where.push(column + ' = ?');
      args.push(value);
    }
  const clause = where.join(' AND ');
  return {
    items: db
      .prepare(
        `${SELECT_REQUEST} WHERE ${clause} ORDER BY ${filters.sort === 'triage' ? TRIAGE_ORDER : 'r.number DESC'} LIMIT ? OFFSET ?`
      )
      .all(...args, filters.limit, filters.offset)
      .map(workRequest),
    total: Number(
      db
        .prepare(
          `SELECT count(*) AS total FROM work_requests r WHERE ${clause}`
        )
        .get(...args)!.total
    ),
    limit: filters.limit,
    offset: filters.offset,
  };
}

/** Every request of the account, oldest first; bounded by the account request limit. */
export function allWorkRequests(db: DatabaseSync, userId: string) {
  return db
    .prepare(SELECT_REQUEST + ' WHERE r.user_id = ? ORDER BY r.number')
    .all(userId)
    .map(workRequest);
}

/**
 * A line of operators reporting one fault should not open ten requests. The existing
 * request is identified only to callers who may read requests: a reporting-only token
 * learns that the problem is known, not which request holds it.
 */
function assertNotDuplicate(
  db: DatabaseSync,
  userId: string,
  assetId: string | null,
  key: string,
  reveal: boolean,
  now: number
) {
  const existing = db
    .prepare(
      "SELECT id, number FROM work_requests WHERE user_id = ? AND status = 'open' AND title_key = ? AND asset_id IS ? AND created_at >= ? ORDER BY number LIMIT 1"
    )
    .get(
      userId,
      key,
      assetId,
      new Date(now - DUPLICATE_WINDOW_MS).toISOString()
    );
  if (!existing) return;
  if (!reveal)
    throw new ApiError(
      409,
      'DUPLICATE_REQUEST',
      'This problem is already reported and waiting for triage.'
    );
  const error = new ApiError(
    409,
    'DUPLICATE_REQUEST',
    `${requestNumber(Number(existing.number))} already reports this problem and is waiting for triage.`
  );
  error.details = { existingId: String(existing.id) };
  throw error;
}

function assertCapacity(db: DatabaseSync, userId: string) {
  const row = db
    .prepare(
      "SELECT count(*) AS total, count(*) FILTER (WHERE status = 'open') AS open FROM work_requests WHERE user_id = ?"
    )
    .get(userId)!;
  if (Number(row.total) >= WORK_REQUEST_LIMIT)
    throw new ApiError(
      409,
      'STORAGE_LIMIT',
      `The account work request limit of ${WORK_REQUEST_LIMIT} was reached.`
    );
  if (Number(row.open) >= OPEN_WORK_REQUEST_LIMIT)
    throw new ApiError(
      409,
      'OPEN_REQUEST_LIMIT',
      `${OPEN_WORK_REQUEST_LIMIT} requests are waiting for triage. Accept or decline some first.`
    );
}

/** Report a problem. The reporter is the acting member or token, never a body field. */
export function createWorkRequest(
  db: DatabaseSync,
  userId: string,
  actor: RequestActor,
  input: WorkRequestInput,
  now = Date.now()
) {
  // Counted per person or token before anything else, so refused attempts count too.
  consumeLimits(
    db,
    actor.tokenId ?? actor.memberId ?? userId,
    [{ scope: 'work-request', ...WORK_REQUEST_RATE }],
    now
  );
  return transaction(db, () => {
    if (input.assetId) getAsset(db, userId, input.assetId);
    const key = titleKey(input.title);
    assertNotDuplicate(
      db,
      userId,
      input.assetId,
      key,
      actor.readsRequests,
      now
    );
    assertCapacity(db, userId);
    const number = Number(
      db
        .prepare(
          'SELECT coalesce(max(number), 0) + 1 AS next FROM work_requests WHERE user_id = ?'
        )
        .get(userId)!.next
    );
    const id = randomUUID();
    const stamp = new Date(now).toISOString();
    db.prepare(
      "INSERT INTO work_requests (id, user_id, number, asset_id, title, title_key, description, location, urgency, status, requested_by, requested_via, work_order_id, decision_note, decided_by, decided_at, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, NULL, '', NULL, NULL, 1, ?, ?)"
    ).run(
      id,
      userId,
      number,
      input.assetId,
      input.title,
      key,
      input.description,
      input.location,
      input.urgency,
      actor.memberId,
      actor.tokenId ?? 'session',
      stamp,
      stamp
    );
    audit(
      db,
      userId,
      'work_request.created',
      id,
      {
        number: requestNumber(number),
        urgency: input.urgency,
        via: actor.tokenId ? 'api_token' : 'session',
      },
      now
    );
    return getWorkRequest(db, userId, id);
  });
}

function undecided(
  db: DatabaseSync,
  userId: string,
  id: string,
  version: number
) {
  const request = getWorkRequest(db, userId, id);
  if (request.version !== version)
    throw versionConflict(
      request.version,
      'This work request changed. Reload before deciding.'
    );
  if (request.status !== 'open')
    throw new ApiError(
      409,
      'REQUEST_DECIDED',
      `${request.number} was already ${request.status}.`
    );
  return request;
}

function recordDecision(
  db: DatabaseSync,
  userId: string,
  id: string,
  decision: {
    status: Exclude<WorkRequestStatus, 'open'>;
    workOrderId: string | null;
    note: string;
    decidedBy: string | null;
  },
  now: number
) {
  const stamp = new Date(now).toISOString();
  db.prepare(
    'UPDATE work_requests SET status = ?, work_order_id = ?, decision_note = ?, decided_by = ?, decided_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
  ).run(
    decision.status,
    decision.workOrderId,
    decision.note,
    decision.decidedBy,
    stamp,
    stamp,
    id,
    userId
  );
}

/** Where the problem is belongs on the work order the technician reads. */
const orderDescription = (request: WorkRequest) =>
  [request.description, request.location && `Location: ${request.location}`]
    .filter(Boolean)
    .join('\n\n');

/**
 * Turn an open request into an open corrective work order in one transaction, through the
 * same checks, limit and audit as POST /work-orders. Unless the triager chooses a priority,
 * the order takes the more urgent of the one its urgency suggests and the one its asset's
 * criticality class sets: an urgent report stays urgent, and a routine report on a class A
 * asset is not left at medium. Both records point at each other.
 */
export function acceptWorkRequest(
  db: DatabaseSync,
  userId: string,
  actor: RequestActor,
  id: string,
  input: z.infer<typeof workRequestAcceptSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const request = undecided(db, userId, id, input.version);
    const assetId =
      input.assetId === undefined ? request.assetId : input.assetId;
    const critical = assetId
      ? getAsset(db, userId, assetId).criticality?.defaultPriority
      : undefined;
    const priority =
      input.priority ??
      (critical
        ? moreUrgent(PRIORITY[request.urgency], critical)
        : PRIORITY[request.urgency]);
    const workOrderId = openOrder(
      db,
      userId,
      {
        title: input.title ?? request.title,
        description: orderDescription(request),
        priority,
        assetId,
        dueAt: input.dueAt ?? null,
        maintenanceType:
          input.maintenanceType === undefined
            ? 'corrective'
            : input.maintenanceType,
        workRequestId: request.id,
      },
      now
    );
    recordDecision(
      db,
      userId,
      id,
      {
        status: 'accepted',
        workOrderId,
        note: input.note,
        decidedBy: actor.memberId,
      },
      now
    );
    audit(
      db,
      userId,
      'work_request.accepted',
      id,
      { number: request.number, workOrderId, priority },
      now
    );
    return {
      workRequest: getWorkRequest(db, userId, id),
      workOrder: getOrder(db, userId, workOrderId, now),
    };
  });
}

export function declineWorkRequest(
  db: DatabaseSync,
  userId: string,
  actor: RequestActor,
  id: string,
  input: z.infer<typeof workRequestDeclineSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const request = undecided(db, userId, id, input.version);
    recordDecision(
      db,
      userId,
      id,
      {
        status: 'declined',
        workOrderId: null,
        note: input.reason,
        decidedBy: actor.memberId,
      },
      now
    );
    // The reason is free text, so the audit entry records only that it was declined.
    audit(
      db,
      userId,
      'work_request.declined',
      id,
      { number: request.number },
      now
    );
    return getWorkRequest(db, userId, id);
  });
}
