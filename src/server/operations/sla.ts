import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import type { slaTargetPatchSchema } from '../contracts';
import { audit, withoutActor } from '../audit';
import { transaction } from '../database';
import { ApiError, versionConflict } from '../errors';

/**
 * Service-level targets. Each workspace may set, per priority, how many hours reactive work
 * may take from being opened to being started (response) and to being completed
 * (resolution). Hours are wall-clock hours: there is no business calendar.
 *
 * - Clocks run on corrective and unclassified orders only. Preventive and inspection work is
 *   opened ahead of its due date by design and is measured against that date instead.
 * - An order takes the targets of its priority when it is opened, and again when its
 *   priority or type changes. Changing a target applies to work opened afterwards.
 * - Each clock stops the first time its milestone is reached; reopening work does not
 *   restart it. A clock is not measured while its order is cancelled.
 */
export const SLA_PRIORITIES = ['critical', 'high', 'medium', 'low'] as const;
export type SlaPriority = (typeof SLA_PRIORITIES)[number];
const PLANNED_TYPES = ['preventive', 'inspection'];
const HOUR = 3600000;
/** A running clock is at risk once this share of its target has elapsed. */
export const AT_RISK_SHARE = 0.75;

export type SlaTarget = {
  priority: SlaPriority;
  responseHours: number | null;
  resolutionHours: number | null;
  /** 0 until targets are first set for the priority. */
  version: number;
  updatedAt: string | null;
};
export type SlaState =
  'on_track' | 'at_risk' | 'breached' | 'met' | 'cancelled';
export type SlaClock = {
  targetHours: number;
  dueAt: string;
  /** The first time the order went in progress (response) or was completed (resolution). */
  stoppedAt: string | null;
  /** `cancelled`: the order was cancelled before the target was met or breached. */
  state: SlaState;
  /** The due time, once it passed without the clock stopping. */
  breachedAt: string | null;
};
export type WorkOrderSla = {
  response: SlaClock | null;
  resolution: SlaClock | null;
};
/** What a work order row stores about its two clocks. */
export type StoredClocks = {
  responseDueAt: string | null;
  resolutionDueAt: string | null;
  respondedAt: string | null;
  resolvedAt: string | null;
  responseBreachedAt: string | null;
  resolutionBreachedAt: string | null;
};

const text = (value: unknown) => (value == null ? null : String(value));
const hours = (value: unknown) => (value == null ? null : Number(value));

function target(
  priority: SlaPriority,
  row: Record<string, unknown> | undefined
): SlaTarget {
  return {
    priority,
    responseHours: hours(row?.response_hours),
    resolutionHours: hours(row?.resolution_hours),
    version: row ? Number(row.version) : 0,
    updatedAt: row ? String(row.updated_at) : null,
  };
}

export function getSlaTarget(
  db: DatabaseSync,
  userId: string,
  priority: SlaPriority
) {
  return target(
    priority,
    db
      .prepare('SELECT * FROM sla_targets WHERE user_id = ? AND priority = ?')
      .get(userId, priority)
  );
}

/** The targets of every priority, most urgent first; a priority without any has nulls. */
export function listSlaTargets(db: DatabaseSync, userId: string) {
  const rows = new Map(
    db
      .prepare('SELECT * FROM sla_targets WHERE user_id = ?')
      .all(userId)
      .map((row) => [String(row.priority), row])
  );
  return {
    items: SLA_PRIORITIES.map((priority) =>
      target(priority, rows.get(priority))
    ),
  };
}

/** Set or clear a priority's targets. Work already open keeps the clocks it started with. */
export function patchSlaTarget(
  db: DatabaseSync,
  userId: string,
  priority: SlaPriority,
  input: z.infer<typeof slaTargetPatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getSlaTarget(db, userId, priority);
    if (old.version !== input.version)
      throw versionConflict(
        old.version,
        'These targets changed. Reload before editing.'
      );
    const responseHours =
      input.responseHours === undefined
        ? old.responseHours
        : input.responseHours;
    const resolutionHours =
      input.resolutionHours === undefined
        ? old.resolutionHours
        : input.resolutionHours;
    if (
      responseHours !== null &&
      resolutionHours !== null &&
      responseHours > resolutionHours
    )
      throw new ApiError(
        400,
        'INVALID_SLA_TARGET',
        'The response target cannot be longer than the resolution target.'
      );
    const stamp = new Date(now).toISOString();
    if (old.version === 0)
      db.prepare(
        'INSERT INTO sla_targets (user_id, priority, response_hours, resolution_hours, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)'
      ).run(userId, priority, responseHours, resolutionHours, stamp, stamp);
    else
      db.prepare(
        'UPDATE sla_targets SET response_hours = ?, resolution_hours = ?, version = version + 1, updated_at = ? WHERE user_id = ? AND priority = ?'
      ).run(responseHours, resolutionHours, stamp, userId, priority);
    audit(
      db,
      userId,
      'sla_target.updated',
      null,
      { priority, responseHours, resolutionHours, version: old.version + 1 },
      now
    );
    return getSlaTarget(db, userId, priority);
  });
}

/** Corrective and unclassified work runs clocks; preventive and inspection work does not. */
export function runsClocks(maintenanceType: string | null) {
  return maintenanceType === null || !PLANNED_TYPES.includes(maintenanceType);
}

/**
 * Refuse turning reactive work into planned work once it has missed a target. Planned work
 * runs no clocks, so the change would stop the remaining one on work already known to be
 * late and file it among the work that was never measured.
 */
export function assertReclassifiable(
  sla: WorkOrderSla,
  from: string | null,
  to: string | null
) {
  if (
    runsClocks(from) &&
    !runsClocks(to) &&
    (sla.response?.state === 'breached' || sla.resolution?.state === 'breached')
  )
    throw new ApiError(
      409,
      'SLA_BREACHED',
      'This work already missed a service-level target, so it stays reactive work.'
    );
}

/** Which running clocks a change stopped: those that had a due time and no longer have one. */
export function stoppedClocks(before: StoredClocks, after: StoredClocks) {
  return {
    response: before.responseDueAt !== null && after.responseDueAt === null,
    resolution:
      before.resolutionDueAt !== null && after.resolutionDueAt === null,
  };
}

/**
 * Refuse a priority change that stops a running clock on work that has already missed a
 * target. A priority without targets measures nothing, so moving late work there would
 * stop its remaining clock as surely as making it planned work.
 */
export function assertReprioritizable(
  sla: WorkOrderSla,
  stopped: ReturnType<typeof stoppedClocks>
) {
  if (
    (stopped.response || stopped.resolution) &&
    (sla.response?.state === 'breached' || sla.resolution?.state === 'breached')
  )
    throw new ApiError(
      409,
      'SLA_BREACHED',
      'This work already missed a service-level target, so it cannot move to a priority that stops measuring it.'
    );
}

/**
 * When the clocks of an order opened at `openedAt` fall due under the workspace's current
 * targets for its priority. Planned work runs no clocks.
 */
export function slaDueTimes(
  db: DatabaseSync,
  userId: string,
  order: { priority: string; maintenanceType: string | null; openedAt: string }
) {
  if (!runsClocks(order.maintenanceType))
    return { response: null, resolution: null };
  const row = db
    .prepare(
      'SELECT response_hours, resolution_hours FROM sla_targets WHERE user_id = ? AND priority = ?'
    )
    .get(userId, order.priority);
  const opened = Date.parse(order.openedAt);
  const due = (value: unknown) =>
    value == null
      ? null
      : new Date(opened + Math.round(Number(value) * HOUR)).toISOString();
  return {
    response: due(row?.response_hours),
    resolution: due(row?.resolution_hours),
  };
}

export function storedClocks(row: Record<string, unknown>): StoredClocks {
  return {
    responseDueAt: text(row.sla_response_due_at),
    resolutionDueAt: text(row.sla_resolution_due_at),
    respondedAt: text(row.sla_responded_at),
    resolvedAt: text(row.sla_resolved_at),
    responseBreachedAt: text(row.sla_response_breached_at),
    resolutionBreachedAt: text(row.sla_resolution_breached_at),
  };
}

/**
 * The clocks a change leaves on an order. Starting the work stops the response clock and
 * completing it the resolution clock, the first time only. A new priority or maintenance
 * type re-times the clocks still running from the new targets, counted from when the order
 * was opened; a clock that stopped, was breached or reached its due time keeps it, so a
 * change never moves or erases a breach.
 */
export function clocksAfterChange(
  db: DatabaseSync,
  userId: string,
  stored: StoredClocks,
  change: {
    openedAt: string;
    priority: string;
    maintenanceType: string | null;
    retime: boolean;
    /** The status the order moves to, when it changes. */
    newStatus: string | null;
  },
  now: number
): StoredClocks {
  const stamp = new Date(now).toISOString();
  const fresh = change.retime ? slaDueTimes(db, userId, change) : null;
  const settled = (
    dueAt: string | null,
    stoppedAt: string | null,
    breachedAt: string | null
  ) =>
    stoppedAt !== null ||
    breachedAt !== null ||
    (dueAt !== null && Date.parse(dueAt) < now);
  return {
    ...stored,
    responseDueAt:
      fresh &&
      !settled(
        stored.responseDueAt,
        stored.respondedAt,
        stored.responseBreachedAt
      )
        ? fresh.response
        : stored.responseDueAt,
    resolutionDueAt:
      fresh &&
      !settled(
        stored.resolutionDueAt,
        stored.resolvedAt,
        stored.resolutionBreachedAt
      )
        ? fresh.resolution
        : stored.resolutionDueAt,
    respondedAt:
      stored.respondedAt ?? (change.newStatus === 'in_progress' ? stamp : null),
    resolvedAt:
      stored.resolvedAt ?? (change.newStatus === 'completed' ? stamp : null),
  };
}

function clock(
  openedAt: number,
  dueAt: string | null,
  stoppedAt: string | null,
  breachedAt: string | null,
  status: string,
  now: number
): SlaClock | null {
  if (dueAt === null) return null;
  const due = Date.parse(dueAt);
  const span = due - openedAt;
  const stopped = stoppedAt === null ? null : Date.parse(stoppedAt);
  const breached =
    breachedAt !== null ||
    (stopped !== null ? stopped > due : status !== 'cancelled' && now > due);
  const state: SlaState = breached
    ? 'breached'
    : stopped !== null
      ? 'met'
      : status === 'cancelled'
        ? 'cancelled'
        : now >= openedAt + span * AT_RISK_SHARE
          ? 'at_risk'
          : 'on_track';
  return {
    targetHours: span / HOUR,
    dueAt,
    stoppedAt,
    state,
    breachedAt: breached ? (breachedAt ?? dueAt) : null,
  };
}

/** Both clocks of a work order row as they stand at `now`. */
export function slaFromRow(
  row: Record<string, unknown>,
  now: number
): WorkOrderSla {
  const stored = storedClocks(row);
  const openedAt = Date.parse(String(row.created_at));
  const status = String(row.status);
  return {
    response: clock(
      openedAt,
      stored.responseDueAt,
      stored.respondedAt,
      stored.responseBreachedAt,
      status,
      now
    ),
    resolution: clock(
      openedAt,
      stored.resolutionDueAt,
      stored.resolvedAt,
      stored.resolutionBreachedAt,
      status,
      now
    ),
  };
}

/** Breaches recorded per clock kind in one call, so a single request stays bounded. */
export const SLA_BREACH_BATCH = 100;
/**
 * The clocks still running, as the partial indexes of migration 22 state them. A response
 * clock runs until the order first goes in progress, so only while it is open.
 */
const RUNNING = {
  response:
    "w.status = 'open' AND w.sla_responded_at IS NULL AND w.sla_response_breached_at IS NULL AND w.sla_response_due_at IS NOT NULL",
  resolution:
    "w.status IN ('open','in_progress') AND w.sla_resolved_at IS NULL AND w.sla_resolution_breached_at IS NULL AND w.sla_resolution_due_at IS NOT NULL",
} as const;
const COLUMNS = {
  response: {
    due: 'sla_response_due_at',
    breached: 'sla_response_breached_at',
  },
  resolution: {
    due: 'sla_resolution_due_at',
    breached: 'sla_resolution_breached_at',
  },
} as const;

/**
 * Record, inside the caller's transaction, each clock that passed its due time without
 * stopping: for one order, one account or every account. The update only takes clocks with
 * no breach yet, so each breach is recorded once however many readers and sweeps find it,
 * and is announced as `work_order.sla_breached` with its target and due time. Recording
 * does not change the order's version: the breach was already visible in its state.
 */
export function recordSlaBreaches(
  db: DatabaseSync,
  now: number,
  scope: { userId?: string; orderId?: string } = {},
  limit = SLA_BREACH_BATCH
) {
  const stamp = new Date(now).toISOString();
  let recorded = 0;
  for (const target of ['response', 'resolution'] as const) {
    const { due, breached } = COLUMNS[target];
    const where = [RUNNING[target], `w.${due} < ?`];
    const args: string[] = [stamp];
    if (scope.userId) {
      where.push('w.user_id = ?');
      args.push(scope.userId);
    }
    if (scope.orderId) {
      where.push('w.id = ?');
      args.push(scope.orderId);
    }
    const rows = db
      .prepare(
        `UPDATE work_orders SET ${breached} = ${due} WHERE id IN (SELECT w.id FROM work_orders w WHERE ${where.join(' AND ')} ORDER BY w.${due}, w.id LIMIT ?) RETURNING id, user_id, ${due} AS due_at`
      )
      .all(...args, limit)
      .sort(
        (a, b) =>
          String(a.due_at).localeCompare(String(b.due_at)) ||
          String(a.id).localeCompare(String(b.id))
      );
    // A breach is the clock's doing, not the act of whoever happened to read the order.
    withoutActor(() => {
      for (const row of rows)
        audit(
          db,
          String(row.user_id),
          'work_order.sla_breached',
          String(row.id),
          { target, dueAt: String(row.due_at) },
          now
        );
    });
    recorded += rows.length;
  }
  return recorded;
}

/**
 * Record the account's overdue clocks before its work orders are read. Most reads find
 * none and take no write lock.
 */
export function detectSlaBreaches(
  db: DatabaseSync,
  userId: string,
  now: number
) {
  const stamp = new Date(now).toISOString();
  const overdue = (target: keyof typeof RUNNING) =>
    `EXISTS (SELECT 1 FROM work_orders w WHERE ${RUNNING[target]} AND w.${COLUMNS[target].due} < ? AND w.user_id = ?)`;
  const found = db
    .prepare(
      `SELECT ${overdue('response')} OR ${overdue('resolution')} AS found`
    )
    .get(stamp, userId, stamp, userId)!.found;
  if (!Number(found)) return 0;
  return transaction(db, () => recordSlaBreaches(db, now, { userId }));
}

/** When the next running clock of any account falls due, if one does. */
export function nextSlaDue(db: DatabaseSync) {
  const due = db
    .prepare(
      `SELECT min(due) AS due FROM (SELECT min(w.sla_response_due_at) AS due FROM work_orders w WHERE ${RUNNING.response} UNION ALL SELECT min(w.sla_resolution_due_at) FROM work_orders w WHERE ${RUNNING.resolution})`
    )
    .get()?.due;
  return due == null ? null : Date.parse(String(due));
}

/**
 * Record one batch of overdue clocks across every account, for the background dispatcher.
 * Returns how many were recorded; nothing is locked when no clock is overdue.
 */
export function sweepSlaBreaches(db: DatabaseSync, now = Date.now()) {
  const due = nextSlaDue(db);
  if (due === null || due >= now) return 0;
  return transaction(db, () => recordSlaBreaches(db, now));
}
