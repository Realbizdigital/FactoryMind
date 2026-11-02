import type { DatabaseSync } from 'node:sqlite';
import { ApiError } from '../../errors';
import { audit } from '../../audit';
import { activeTechnician, assertHoldsCraft } from '../technicians';
import { stoppedClocks, type StoredClocks } from '../sla';

/**
 * Check the assignment a write leaves on an order. A new assignee must be an active
 * technician of the workspace, and only while the work is still to be done; whoever is
 * assigned must hold the order's craft when either of them changes.
 */
export function assertAssignment(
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
export function auditAssignment(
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
export function auditReclassification(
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
export function auditReprioritization(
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
