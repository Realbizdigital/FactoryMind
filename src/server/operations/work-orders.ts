import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import type { RiskClass } from '@/lib/criticality';
import {
  orderPatchSchema,
  orderFiltersSchema,
  paginationSchema,
  type OrderInput,
} from '../contracts';
import { ApiError, notFound } from '../errors';
import { transaction } from '../database';
import { audit } from '../audit';
import { getAsset, SUBTREE_IDS } from './assets';
import { assertFailureCodes } from './failures';
import {
  assertPermitAllows,
  cancelOrderPermit,
  ORDER_ISOLATION_COLUMNS,
  orderIsolation,
  type OrderIsolation,
  type PermitAuthority,
} from './isolation';
import {
  activeTechnician,
  assertHoldsCraft,
  craftId,
  memberTechnician,
  nextCraftId,
} from './technicians';
import {
  assertReclassifiable,
  assertReprioritizable,
  clocksAfterChange,
  recordSlaBreaches,
  slaDueTimes,
  slaFromRow,
  stoppedClocks,
  storedClocks,
  type StoredClocks,
  type WorkOrderSla,
} from './sla';
export type OrderPriority = NonNullable<OrderInput['priority']>;
export type WorkOrder = {
  id: string;
  assetId: string | null;
  /** The criticality class of the order's asset as it stands now. */
  assetRiskClass: RiskClass | null;
  title: string;
  description: string;
  priority: string;
  status: string;
  dueAt: string | null;
  maintenanceType: 'corrective' | 'preventive' | 'inspection' | null;
  startedAt: string | null;
  completedAt: string | null;
  scheduleId: string | null;
  /** Set when a usage-based plan opened the order, with the counter value it was due at. */
  meterPlanId: string | null;
  meterDue: number | null;
  /** The work request this order was accepted from. */
  workRequestId: string | null;
  /** The technician responsible for the work, with their name. */
  assigneeId: string | null;
  assigneeName: string | null;
  /** The craft the work needs, by name. */
  craft: string | null;
  /** Planned labour, in hours. */
  estimatedHours: number | null;
  /** The ISO week the work is planned for, such as 2026-W46. */
  scheduledWeek: string | null;
  /** Response and resolution clocks under the workspace's service-level targets. */
  sla: WorkOrderSla;
  /** Whether the work needs a permit to start, and the order's newest permit. */
  isolation: OrderIsolation;
  checklist: { total: number; done: number; requiredOpen: number };
  /** Failure report for corrective work: catalogue codes and production time lost. */
  failure: {
    problemCode: string | null;
    causeCode: string | null;
    remedyCode: string | null;
    downtimeMinutes: number | null;
  };
  version: number;
  createdAt: string;
  updatedAt: string;
};
/** Work-order columns, checklist progress, assignment names and isolation, for queries over `work_orders w`. */
const ORDER_COLUMNS =
  ORDER_ISOLATION_COLUMNS +
  ', w.*, (SELECT count(*) FROM work_order_checklist c WHERE c.work_order_id = w.id) AS checklist_total, (SELECT count(*) FROM work_order_checklist c WHERE c.work_order_id = w.id AND c.done_at IS NOT NULL) AS checklist_done, (SELECT count(*) FROM work_order_checklist c WHERE c.work_order_id = w.id AND c.required = 1 AND c.done_at IS NULL) AS checklist_required_open, (SELECT coalesce(t.name, u.name) FROM technicians t LEFT JOIN users u ON u.id = t.member_id WHERE t.id = w.assignee_id AND t.user_id = w.user_id) AS assignee_name, (SELECT c.name FROM crafts c WHERE c.id = w.craft_id AND c.user_id = w.user_id) AS craft_name, (SELECT k.risk_class FROM asset_criticality k WHERE k.asset_id = w.asset_id AND k.user_id = w.user_id) AS asset_risk_class';
function order(row: Record<string, unknown>, now: number): WorkOrder {
  return {
    id: String(row.id),
    assetId: row.asset_id === null ? null : String(row.asset_id),
    assetRiskClass:
      row.asset_risk_class == null
        ? null
        : (String(row.asset_risk_class) as RiskClass),
    title: String(row.title),
    description: String(row.description),
    priority: String(row.priority),
    status: String(row.status),
    dueAt: row.due_at === null ? null : String(row.due_at),
    maintenanceType:
      row.maintenance_type === null
        ? null
        : (String(row.maintenance_type) as WorkOrder['maintenanceType']),
    startedAt: row.started_at === null ? null : String(row.started_at),
    completedAt: row.completed_at === null ? null : String(row.completed_at),
    scheduleId: row.schedule_id === null ? null : String(row.schedule_id),
    meterPlanId: row.meter_plan_id == null ? null : String(row.meter_plan_id),
    meterDue: row.meter_due == null ? null : Number(row.meter_due),
    workRequestId:
      row.work_request_id == null ? null : String(row.work_request_id),
    assigneeId: row.assignee_id == null ? null : String(row.assignee_id),
    assigneeName: row.assignee_name == null ? null : String(row.assignee_name),
    craft: row.craft_name == null ? null : String(row.craft_name),
    estimatedHours:
      row.estimated_hours == null ? null : Number(row.estimated_hours),
    scheduledWeek:
      row.scheduled_week == null ? null : String(row.scheduled_week),
    sla: slaFromRow(row, now),
    isolation: orderIsolation(row),
    checklist: {
      total: Number(row.checklist_total ?? 0),
      done: Number(row.checklist_done ?? 0),
      requiredOpen: Number(row.checklist_required_open ?? 0),
    },
    failure: {
      problemCode: row.problem_code == null ? null : String(row.problem_code),
      causeCode: row.cause_code == null ? null : String(row.cause_code),
      remedyCode: row.remedy_code == null ? null : String(row.remedy_code),
      downtimeMinutes:
        row.downtime_minutes == null ? null : Number(row.downtime_minutes),
    },
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}
/** A work order, with its service-level clocks as they stand at `now`. */
export function getOrder(
  db: DatabaseSync,
  userId: string,
  id: string,
  now = Date.now()
) {
  const row = db
    .prepare(
      'SELECT ' +
        ORDER_COLUMNS +
        ' FROM work_orders w WHERE id = ? AND user_id = ?'
    )
    .get(id, userId);
  if (!row) throw notFound();
  return order(row, now);
}
export function listOrders(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof orderFiltersSchema>,
  now = Date.now()
) {
  const where = ['user_id = ?'];
  const args: SQLInputValue[] = [userId];
  const subtree = filters.includeDescendants === 'true';
  if (subtree && filters.assetId) {
    where.push(`asset_id IN (${SUBTREE_IDS})`);
    args.push(filters.assetId, userId, userId);
  }
  for (const [column, value] of [
    ['status', filters.status],
    ['priority', filters.priority],
    ['asset_id', subtree ? undefined : filters.assetId],
    ['maintenance_type', filters.maintenanceType],
    ['assignee_id', filters.assigneeId],
    ['scheduled_week', filters.scheduledWeek],
  ] as const) {
    if (value) {
      where.push(column + ' = ?');
      args.push(value);
    }
  }
  if (filters.craft) {
    where.push(
      'craft_id IN (SELECT id FROM crafts WHERE user_id = ? AND name = ?)'
    );
    args.push(userId, filters.craft);
  }
  if (filters.riskClass) {
    where.push(
      'asset_id IN (SELECT asset_id FROM asset_criticality WHERE user_id = ? AND risk_class = ?)'
    );
    args.push(userId, filters.riskClass);
  }
  if (filters.dueBefore) {
    where.push('due_at < ?');
    args.push(new Date(filters.dueBefore).toISOString());
  }
  const clause = where.join(' AND ');
  const ordering =
    filters.sort === 'due'
      ? 'due_at IS NULL ASC, due_at ASC, created_at DESC, id DESC'
      : 'created_at DESC, id DESC';
  return {
    items: db
      .prepare(
        'SELECT ' +
          ORDER_COLUMNS +
          ' FROM work_orders w WHERE ' +
          clause +
          ' ORDER BY ' +
          ordering +
          ' LIMIT ? OFFSET ?'
      )
      .all(...args, filters.limit, filters.offset)
      .map((row) => order(row, now)),
    total: Number(
      db
        .prepare('SELECT count(*) AS total FROM work_orders WHERE ' + clause)
        .get(...args)!.total
    ),
    limit: filters.limit,
    offset: filters.offset,
  };
}
const PRIORITY_RANK =
  "CASE w.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END";
/**
 * The open and in-progress orders assigned to the signed-in person's technician record in
 * this workspace, most urgent first: by priority, then due date (undated last), then age.
 * Work stays listed while their record is inactive, since nobody else has taken it yet.
 */
export function myWork(
  db: DatabaseSync,
  userId: string,
  memberId: string,
  page: z.infer<typeof paginationSchema>,
  now = Date.now()
) {
  const technician = memberTechnician(db, userId, memberId);
  const empty = { items: [], total: 0, limit: page.limit, offset: page.offset };
  if (!technician) return { technician, ...empty };
  const clause =
    "w.user_id = ? AND w.assignee_id = ? AND w.status IN ('open','in_progress')";
  return {
    technician,
    items: db
      .prepare(
        `SELECT ${ORDER_COLUMNS} FROM work_orders w WHERE ${clause} ORDER BY ${PRIORITY_RANK}, w.due_at IS NULL, w.due_at, w.created_at, w.id LIMIT ? OFFSET ?`
      )
      .all(userId, technician.id, page.limit, page.offset)
      .map((row) => order(row, now)),
    total: Number(
      db
        .prepare(`SELECT count(*) AS total FROM work_orders w WHERE ${clause}`)
        .get(userId, technician.id)!.total
    ),
    limit: page.limit,
    offset: page.offset,
  };
}
export const WORK_ORDER_LIMIT = 5000;
export function countOrders(db: DatabaseSync, userId: string) {
  return Number(
    db
      .prepare('SELECT count(*) AS total FROM work_orders WHERE user_id = ?')
      .get(userId)!.total
  );
}
/** Insert an open work order inside the caller's transaction. Ownership and limits are the caller's responsibility. */
export function insertOrder(
  db: DatabaseSync,
  userId: string,
  input: Pick<OrderInput, 'title' | 'description'> & {
    priority: OrderPriority;
    assetId?: string | null;
    dueAt?: string | null;
    maintenanceType?: OrderInput['maintenanceType'];
    scheduleId?: string | null;
    problemCode?: string | null;
    causeCode?: string | null;
    remedyCode?: string | null;
    downtimeMinutes?: number | null;
    workRequestId?: string | null;
    assigneeId?: string | null;
    craftId?: string | null;
    estimatedHours?: number | null;
    scheduledWeek?: string | null;
  },
  now: number
) {
  const id = randomUUID();
  const stamp = new Date(now).toISOString();
  const due = slaDueTimes(db, userId, {
    priority: input.priority,
    maintenanceType: input.maintenanceType ?? null,
    openedAt: stamp,
  });
  db.prepare(
    "INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, due_at, maintenance_type, schedule_id, problem_code, cause_code, remedy_code, downtime_minutes, work_request_id, assignee_id, craft_id, estimated_hours, scheduled_week, sla_response_due_at, sla_resolution_due_at, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)"
  ).run(
    id,
    userId,
    input.assetId || null,
    input.title,
    input.description,
    input.priority,
    input.dueAt ? new Date(input.dueAt).toISOString() : null,
    input.maintenanceType ?? null,
    input.scheduleId ?? null,
    input.problemCode ?? null,
    input.causeCode ?? null,
    input.remedyCode ?? null,
    input.downtimeMinutes ?? null,
    input.workRequestId ?? null,
    input.assigneeId ?? null,
    input.craftId ?? null,
    input.estimatedHours ?? null,
    input.scheduledWeek ?? null,
    due.response,
    due.resolution,
    stamp,
    stamp
  );
  return id;
}

/**
 * Check the assignment a write leaves on an order. A new assignee must be an active
 * technician of the workspace, and only while the work is still to be done; whoever is
 * assigned must hold the order's craft when either of them changes.
 */
function assertAssignment(
  db: DatabaseSync,
  userId: string,
  next: { assigneeId: string | null; craftId: string | null; status: string },
  previous: { assigneeId: string | null; craftId: string | null }
) {
  const reassigned = next.assigneeId !== previous.assigneeId;
  if (
    reassigned &&
    (next.status === 'completed' || next.status === 'cancelled')
  )
    throw new ApiError(
      409,
      'ORDER_CLOSED',
      'Reopen the work order before changing who it is assigned to.'
    );
  if (next.assigneeId === null) return;
  if (reassigned) activeTechnician(db, userId, next.assigneeId);
  if (
    next.craftId !== null &&
    (reassigned || next.craftId !== previous.craftId)
  )
    assertHoldsCraft(db, userId, next.assigneeId, next.craftId);
}

/** Record who the work moved to, after the change it belongs to. */
function auditAssignment(
  db: DatabaseSync,
  userId: string,
  id: string,
  assigneeId: string | null,
  previousAssigneeId: string | null,
  now: number
) {
  if (assigneeId === previousAssigneeId) return;
  if (assigneeId === null)
    audit(db, userId, 'work_order.unassigned', id, { previousAssigneeId }, now);
  else
    audit(
      db,
      userId,
      'work_order.assigned',
      id,
      { assigneeId, previousAssigneeId },
      now
    );
}

/**
 * Record the week the work moved to, after the change it belongs to. `metadata` says what
 * moved it when that was not a direct edit.
 */
export function auditScheduledWeek(
  db: DatabaseSync,
  userId: string,
  id: string,
  week: string | null,
  previousWeek: string | null,
  now: number,
  metadata: Record<string, boolean> = {}
) {
  if (week === previousWeek) return;
  if (week === null)
    audit(
      db,
      userId,
      'work_order.unscheduled',
      id,
      { previousWeek, ...metadata },
      now
    );
  else
    audit(
      db,
      userId,
      'work_order.scheduled',
      id,
      { week, previousWeek, ...metadata },
      now
    );
}

/**
 * Record a change of maintenance type, after the change it belongs to, with the clocks it
 * stopped: a running clock that no longer has a due time.
 */
function auditReclassification(
  db: DatabaseSync,
  userId: string,
  id: string,
  type: { from: string | null; to: string | null },
  clocks: { before: StoredClocks; after: StoredClocks },
  now: number
) {
  if (type.from === type.to) return;
  const stopped = stoppedClocks(clocks.before, clocks.after);
  audit(
    db,
    userId,
    'work_order.reclassified',
    id,
    {
      maintenanceType: type.to,
      previousMaintenanceType: type.from,
      responseClockStopped: stopped.response,
      resolutionClockStopped: stopped.resolution,
    },
    now
  );
}

/**
 * Record a change of priority, after the change it belongs to, with the due times it left
 * on both clocks: re-timed, started or stopped, or kept where a clock had already settled.
 */
function auditReprioritization(
  db: DatabaseSync,
  userId: string,
  id: string,
  priority: { from: string; to: string },
  clocks: { before: StoredClocks; after: StoredClocks },
  now: number
) {
  if (priority.from === priority.to) return;
  const stopped = stoppedClocks(clocks.before, clocks.after);
  audit(
    db,
    userId,
    'work_order.reprioritized',
    id,
    {
      priority: priority.to,
      previousPriority: priority.from,
      responseDueAt: clocks.after.responseDueAt,
      previousResponseDueAt: clocks.before.responseDueAt,
      resolutionDueAt: clocks.after.resolutionDueAt,
      previousResolutionDueAt: clocks.before.resolutionDueAt,
      responseClockStopped: stopped.response,
      resolutionClockStopped: stopped.resolution,
    },
    now
  );
}

/**
 * Validate, insert and audit a new work order inside the caller's transaction. Without a
 * priority, the order takes the one its asset's criticality class sets, and medium for an
 * asset never assessed or no asset at all.
 */
export function openOrder(
  db: DatabaseSync,
  userId: string,
  input: OrderInput & { workRequestId?: string },
  now: number
) {
  const asset = input.assetId ? getAsset(db, userId, input.assetId) : null;
  const priority =
    input.priority ?? asset?.criticality?.defaultPriority ?? 'medium';
  assertFailureCodes(db, userId, {
    problem: input.problemCode,
    cause: input.causeCode,
    remedy: input.remedyCode,
  });
  const assignment = {
    assigneeId: input.assigneeId ?? null,
    craftId: input.craft ? craftId(db, userId, input.craft) : null,
  };
  assertAssignment(
    db,
    userId,
    { ...assignment, status: 'open' },
    { assigneeId: null, craftId: null }
  );
  if (countOrders(db, userId) >= WORK_ORDER_LIMIT)
    throw new ApiError(
      409,
      'STORAGE_LIMIT',
      'The work order account limit was reached.'
    );
  const id = insertOrder(
    db,
    userId,
    { ...input, ...assignment, priority },
    now
  );
  audit(db, userId, 'work_order.created', id, {}, now);
  auditAssignment(db, userId, id, assignment.assigneeId, null, now);
  auditScheduledWeek(db, userId, id, input.scheduledWeek ?? null, null, now);
  return id;
}
export function createOrder(
  db: DatabaseSync,
  userId: string,
  input: OrderInput,
  now = Date.now()
) {
  return transaction(db, () =>
    getOrder(db, userId, openOrder(db, userId, input, now), now)
  );
}
/** PATCH semantics: undefined keeps the stored value, null clears it. */
const keep = <T>(next: T | null | undefined, current: T | null) =>
  next === undefined ? current : next;
const transitions: Record<string, string[]> = {
  open: ['in_progress', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: ['open'],
  cancelled: ['open'],
};
/**
 * Change a work order. Cancelling work under a permit in force ends the permit, which takes
 * the caller's `authority` to close permits (see cancelOrderPermit).
 */
export function patchOrder(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof orderPatchSchema>,
  authority: PermitAuthority,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getOrder(db, userId, id, now);
    if (old.version !== input.version)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This work order changed. Reload before editing.'
      );
    if (input.assetId) getAsset(db, userId, input.assetId);
    // Only new codes must be active: a code retired later stays on the orders that use it.
    const fresh = (next: string | null | undefined, stored: string | null) =>
      next === stored ? undefined : next;
    assertFailureCodes(db, userId, {
      problem: fresh(input.problemCode, old.failure.problemCode),
      cause: fresh(input.causeCode, old.failure.causeCode),
      remedy: fresh(input.remedyCode, old.failure.remedyCode),
    });
    if (
      input.status &&
      input.status !== old.status &&
      !transitions[old.status].includes(input.status)
    )
      throw new ApiError(
        409,
        'INVALID_TRANSITION',
        'This work order status transition is not allowed.'
      );
    const status = input.status ?? old.status;
    const assetId = input.assetId === undefined ? old.assetId : input.assetId;
    assertPermitAllows(
      db,
      userId,
      id,
      { status: old.status, assetId: old.assetId },
      { status, assetId }
    );
    // A clock that ran out before this change is recorded first, so starting or completing
    // the work late still counts as a breach.
    recordSlaBreaches(db, now, { userId, orderId: id });
    const stored = db
      .prepare(
        'SELECT craft_id, sla_response_due_at, sla_resolution_due_at, sla_responded_at, sla_resolved_at, sla_response_breached_at, sla_resolution_breached_at FROM work_orders WHERE id = ? AND user_id = ?'
      )
      .get(id, userId)!;
    const oldCraftId =
      stored.craft_id === null ? null : String(stored.craft_id);
    const assigneeId = keep(input.assigneeId, old.assigneeId);
    // A retired craft may stay on the order that already names it.
    const craft = nextCraftId(db, userId, input.craft, oldCraftId);
    assertAssignment(
      db,
      userId,
      { assigneeId, craftId: craft, status },
      { assigneeId: old.assigneeId, craftId: oldCraftId }
    );
    if (
      input.status === 'completed' &&
      old.status !== 'completed' &&
      old.checklist.requiredOpen > 0
    )
      throw new ApiError(
        409,
        'CHECKLIST_INCOMPLETE',
        `${old.checklist.requiredOpen} required checklist item${old.checklist.requiredOpen === 1 ? ' is' : 's are'} not done.`
      );
    const dueAt =
      input.dueAt === undefined
        ? old.dueAt
        : input.dueAt
          ? new Date(input.dueAt).toISOString()
          : null;
    const scheduledWeek = keep(input.scheduledWeek, old.scheduledWeek);
    const stamp = new Date(now).toISOString();
    // Lifecycle times: starting records startedAt, completing records completedAt,
    // reopening clears both so repair-time metrics only count finished work.
    const changed = status !== old.status;
    const startedAt =
      changed && status === 'in_progress'
        ? stamp
        : changed && status === 'open'
          ? null
          : old.startedAt;
    const completedAt =
      changed && status === 'completed'
        ? stamp
        : changed
          ? null
          : old.completedAt;
    const priority = input.priority ?? old.priority;
    const maintenanceType =
      input.maintenanceType === undefined
        ? old.maintenanceType
        : input.maintenanceType;
    assertReclassifiable(old.sla, old.maintenanceType, maintenanceType);
    const before = storedClocks(stored);
    const clocks = clocksAfterChange(
      db,
      userId,
      before,
      {
        openedAt: old.createdAt,
        priority,
        maintenanceType,
        retime:
          priority !== old.priority || maintenanceType !== old.maintenanceType,
        newStatus: changed ? status : null,
      },
      now
    );
    if (priority !== old.priority)
      assertReprioritizable(old.sla, stoppedClocks(before, clocks));
    if (status === 'cancelled' && old.status !== 'cancelled')
      cancelOrderPermit(db, userId, id, authority, now);
    db.prepare(
      'UPDATE work_orders SET asset_id = ?, title = ?, description = ?, priority = ?, status = ?, due_at = ?, maintenance_type = ?, started_at = ?, completed_at = ?, problem_code = ?, cause_code = ?, remedy_code = ?, downtime_minutes = ?, assignee_id = ?, craft_id = ?, estimated_hours = ?, scheduled_week = ?, sla_response_due_at = ?, sla_resolution_due_at = ?, sla_responded_at = ?, sla_resolved_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(
      assetId,
      input.title ?? old.title,
      input.description ?? old.description,
      priority,
      status,
      dueAt,
      maintenanceType,
      startedAt,
      completedAt,
      keep(input.problemCode, old.failure.problemCode),
      keep(input.causeCode, old.failure.causeCode),
      keep(input.remedyCode, old.failure.remedyCode),
      keep(input.downtimeMinutes, old.failure.downtimeMinutes),
      assigneeId,
      craft,
      keep(input.estimatedHours, old.estimatedHours),
      scheduledWeek,
      clocks.responseDueAt,
      clocks.resolutionDueAt,
      clocks.respondedAt,
      clocks.resolvedAt,
      stamp,
      id,
      userId
    );
    audit(
      db,
      userId,
      'work_order.updated',
      id,
      { version: old.version + 1, status: input.status ?? old.status },
      now
    );
    auditAssignment(db, userId, id, assigneeId, old.assigneeId, now);
    auditScheduledWeek(db, userId, id, scheduledWeek, old.scheduledWeek, now);
    auditReclassification(
      db,
      userId,
      id,
      { from: old.maintenanceType, to: maintenanceType },
      { before, after: clocks },
      now
    );
    auditReprioritization(
      db,
      userId,
      id,
      { from: old.priority, to: priority },
      { before, after: clocks },
      now
    );
    if (input.status === 'completed' && old.status !== 'completed')
      audit(db, userId, 'work_order.completed', id, {}, now);
    // A higher priority or a reopened order can leave a clock already past its due time.
    recordSlaBreaches(db, now, { userId, orderId: id });
    return getOrder(db, userId, id, now);
  });
}
