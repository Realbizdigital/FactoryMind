import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import type { slaTargetPatchSchema } from '../contracts';
import { audit } from '../audit';
import { transaction } from '../database';
import { ApiError } from '../errors';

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
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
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

/**
 * When the clocks of an order opened at `openedAt` fall due under the workspace's current
 * targets for its priority. Planned work runs no clocks.
 */
export function slaDueTimes(
  db: DatabaseSync,
  userId: string,
  order: { priority: string; maintenanceType: string | null; openedAt: string }
) {
  if (order.maintenanceType && PLANNED_TYPES.includes(order.maintenanceType))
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
