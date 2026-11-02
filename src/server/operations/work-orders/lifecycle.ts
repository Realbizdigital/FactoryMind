import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import { orderPatchSchema, type OrderInput } from '../../contracts';
import { ApiError, versionConflict } from '../../errors';
import { transaction } from '../../database';
import { audit } from '../../audit';
import { getAsset } from '../assets';
import { assertFailureCodes } from '../failures';
import {
  assertPermitAllows,
  cancelOrderPermit,
  type PermitAuthority,
} from '../isolation';
import { craftId, nextCraftId } from '../technicians';
import {
  assertReclassifiable,
  assertReprioritizable,
  clocksAfterChange,
  recordSlaBreaches,
  slaDueTimes,
  stoppedClocks,
  storedClocks,
} from '../sla';
import {
  assertAssignment,
  auditAssignment,
  auditReclassification,
  auditReprioritization,
  auditScheduledWeek,
} from './changes';
import {
  countOrders,
  getOrder,
  type OrderPriority,
  WORK_ORDER_LIMIT,
} from './queries';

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
      throw versionConflict(
        old.version,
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
