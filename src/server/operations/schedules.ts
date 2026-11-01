import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import {
  scheduleFiltersSchema,
  schedulePatchSchema,
  type ScheduleInput,
} from '../contracts';
import { ApiError, notFound } from '../errors';
import { transaction } from '../database';
import { audit } from '../audit';
import { getAsset } from './assets';
import { countOrders, insertOrder, WORK_ORDER_LIMIT } from './work-orders';
import { appendChecklist } from './checklists';
import { craftId, nextCraftId } from './technicians';

const DAY = 86400000;
export const SCHEDULE_LIMIT = 500;

export type MaintenanceSchedule = {
  id: string;
  assetId: string | null;
  title: string;
  description: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  maintenanceType: 'preventive' | 'inspection';
  intervalDays: number;
  leadDays: number;
  nextDueAt: string;
  active: boolean;
  lastGeneratedAt: string | null;
  checklist: { description: string; required: boolean }[];
  /** The craft and hours estimate each generated work order starts with. */
  craft: string | null;
  estimatedHours: number | null;
  version: number;
  createdAt: string;
  updatedAt: string;
};
export type ScheduleRun = {
  generated: { scheduleId: string; workOrderId: string; dueAt: string }[];
  skippedOccurrences: number;
  skippedRetiredAssets: number;
  limited: boolean;
};

/** Schedule columns and the default craft's current name, for queries over `maintenance_schedules s`. */
const SELECT_SCHEDULE =
  'SELECT s.*, c.name AS craft_name FROM maintenance_schedules s LEFT JOIN crafts c ON c.id = s.craft_id AND c.user_id = s.user_id';
function schedule(row: Record<string, unknown>): MaintenanceSchedule {
  return {
    id: String(row.id),
    assetId: row.asset_id === null ? null : String(row.asset_id),
    title: String(row.title),
    description: String(row.description),
    priority: String(row.priority) as MaintenanceSchedule['priority'],
    maintenanceType: String(
      row.maintenance_type
    ) as MaintenanceSchedule['maintenanceType'],
    intervalDays: Number(row.interval_days),
    leadDays: Number(row.lead_days),
    nextDueAt: String(row.next_due_at),
    active: Number(row.active) === 1,
    lastGeneratedAt:
      row.last_generated_at === null ? null : String(row.last_generated_at),
    checklist: JSON.parse(String(row.checklist_json ?? '[]')),
    craft: row.craft_name == null ? null : String(row.craft_name),
    estimatedHours:
      row.estimated_hours == null ? null : Number(row.estimated_hours),
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function getSchedule(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare(SELECT_SCHEDULE + ' WHERE s.id = ? AND s.user_id = ?')
    .get(id, userId);
  if (!row) throw notFound();
  return schedule(row);
}
export function listSchedules(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof scheduleFiltersSchema>
) {
  const where = ['s.user_id = ?'];
  const args: SQLInputValue[] = [userId];
  if (filters.assetId) {
    where.push('s.asset_id = ?');
    args.push(filters.assetId);
  }
  if (filters.active) {
    where.push('s.active = ?');
    args.push(filters.active === 'true' ? 1 : 0);
  }
  const clause = where.join(' AND ');
  return {
    items: db
      .prepare(
        SELECT_SCHEDULE +
          ' WHERE ' +
          clause +
          ' ORDER BY s.active DESC, s.next_due_at ASC, s.id ASC LIMIT ? OFFSET ?'
      )
      .all(...args, filters.limit, filters.offset)
      .map(schedule),
    total: Number(
      db
        .prepare(
          'SELECT count(*) AS total FROM maintenance_schedules s WHERE ' +
            clause
        )
        .get(...args)!.total
    ),
    limit: filters.limit,
    offset: filters.offset,
  };
}
export function createSchedule(
  db: DatabaseSync,
  userId: string,
  input: ScheduleInput,
  now = Date.now()
) {
  return transaction(db, () => {
    if (input.assetId) getAsset(db, userId, input.assetId);
    if (
      Number(
        db
          .prepare(
            'SELECT count(*) AS total FROM maintenance_schedules WHERE user_id = ?'
          )
          .get(userId)!.total
      ) >= SCHEDULE_LIMIT
    )
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        `The account maintenance schedule limit of ${SCHEDULE_LIMIT} was reached.`
      );
    const craft = input.craft ? craftId(db, userId, input.craft) : null;
    const id = randomUUID();
    const stamp = new Date(now).toISOString();
    db.prepare(
      'INSERT INTO maintenance_schedules (id, user_id, asset_id, title, description, priority, maintenance_type, interval_days, lead_days, next_due_at, active, last_generated_at, version, created_at, updated_at, checklist_json, craft_id, estimated_hours) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?, ?, ?, ?)'
    ).run(
      id,
      userId,
      input.assetId || null,
      input.title,
      input.description,
      input.priority,
      input.maintenanceType,
      input.intervalDays,
      input.leadDays,
      new Date(input.firstDueAt).toISOString(),
      input.active ? 1 : 0,
      stamp,
      stamp,
      JSON.stringify(input.checklist),
      craft,
      input.estimatedHours ?? null
    );
    audit(db, userId, 'maintenance_schedule.created', id, {}, now);
    return getSchedule(db, userId, id);
  });
}
export function patchSchedule(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof schedulePatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getSchedule(db, userId, id);
    if (old.version !== input.version)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This schedule changed. Reload before editing.'
      );
    if (input.assetId) getAsset(db, userId, input.assetId);
    const intervalDays = input.intervalDays ?? old.intervalDays;
    const leadDays = input.leadDays ?? old.leadDays;
    if (leadDays >= intervalDays)
      throw new ApiError(
        400,
        'INVALID_SCHEDULE',
        'leadDays must be shorter than intervalDays.'
      );
    const stored = db
      .prepare(
        'SELECT craft_id FROM maintenance_schedules WHERE id = ? AND user_id = ?'
      )
      .get(id, userId)!;
    db.prepare(
      'UPDATE maintenance_schedules SET asset_id = ?, title = ?, description = ?, priority = ?, maintenance_type = ?, interval_days = ?, lead_days = ?, next_due_at = ?, active = ?, checklist_json = ?, craft_id = ?, estimated_hours = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(
      input.assetId === undefined ? old.assetId : input.assetId,
      input.title ?? old.title,
      input.description ?? old.description,
      input.priority ?? old.priority,
      input.maintenanceType ?? old.maintenanceType,
      intervalDays,
      leadDays,
      input.nextDueAt ? new Date(input.nextDueAt).toISOString() : old.nextDueAt,
      (input.active ?? old.active) ? 1 : 0,
      JSON.stringify(input.checklist ?? old.checklist),
      nextCraftId(
        db,
        userId,
        input.craft,
        stored.craft_id === null ? null : String(stored.craft_id)
      ),
      input.estimatedHours === undefined
        ? old.estimatedHours
        : input.estimatedHours,
      new Date(now).toISOString(),
      id,
      userId
    );
    audit(
      db,
      userId,
      'maintenance_schedule.updated',
      id,
      { version: old.version + 1 },
      now
    );
    return getSchedule(db, userId, id);
  });
}
/** Delete a schedule. Generated work orders remain and lose their schedule link. */
export function deleteSchedule(
  db: DatabaseSync,
  userId: string,
  id: string,
  version: number,
  now = Date.now()
) {
  transaction(db, () => {
    const old = getSchedule(db, userId, id);
    if (old.version !== version)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This schedule changed. Reload before deleting.'
      );
    db.prepare(
      'DELETE FROM maintenance_schedules WHERE id = ? AND user_id = ?'
    ).run(id, userId);
    audit(db, userId, 'maintenance_schedule.deleted', id, {}, now);
  });
}

/** The first occurrence at or after `after`, stepping from `due` by whole intervals. */
export function nextOccurrence(
  due: number,
  intervalDays: number,
  after: number
) {
  const step = intervalDays * DAY;
  if (due >= after) return due;
  return due + Math.ceil((after - due) / step) * step;
}

/**
 * Open work orders for active schedules whose next due date, less the lead time, has
 * arrived. The earliest pending occurrence is generated; later occurrences that are
 * already in the past are skipped rather than flooding the backlog, and the next future
 * occurrence is generated too when it falls inside the lead time. A unique
 * (schedule, due date) index keeps generation idempotent.
 */
export function runSchedules(
  db: DatabaseSync,
  userId: string,
  now = Date.now()
): ScheduleRun {
  return transaction(db, () => {
    const schedules = db
      .prepare(
        SELECT_SCHEDULE +
          ' WHERE s.user_id = ? AND s.active = 1 ORDER BY s.next_due_at, s.id'
      )
      .all(userId)
      .map((row) => ({
        ...schedule(row),
        craftId: row.craft_id === null ? null : String(row.craft_id),
      }));
    const result: ScheduleRun = {
      generated: [],
      skippedOccurrences: 0,
      skippedRetiredAssets: 0,
      limited: false,
    };
    const stamp = new Date(now).toISOString();
    type Due = MaintenanceSchedule & { craftId: string | null };
    const pending = (value: Due, due: number) =>
      due - value.leadDays * DAY <= now;
    /** Returns false when the account work-order limit stops generation. */
    const generate = (value: Due, due: number) => {
      const dueAt = new Date(due).toISOString();
      if (
        db
          .prepare(
            'SELECT 1 FROM work_orders WHERE schedule_id = ? AND due_at = ?'
          )
          .get(value.id, dueAt)
      )
        return true;
      if (countOrders(db, userId) >= WORK_ORDER_LIMIT) {
        result.limited = true;
        return false;
      }
      const workOrderId = insertOrder(
        db,
        userId,
        {
          assetId: value.assetId,
          title: value.title,
          description: value.description,
          priority: value.priority,
          dueAt,
          maintenanceType: value.maintenanceType,
          scheduleId: value.id,
          // The schedule's craft stays on its orders even after the craft is retired.
          craftId: value.craftId,
          estimatedHours: value.estimatedHours,
        },
        now
      );
      appendChecklist(db, userId, workOrderId, value.checklist, now);
      audit(
        db,
        userId,
        'work_order.created',
        workOrderId,
        { source: 'schedule' },
        now
      );
      result.generated.push({ scheduleId: value.id, workOrderId, dueAt });
      return true;
    };
    for (const value of schedules) {
      let due = Date.parse(value.nextDueAt);
      if (!pending(value, due)) continue;
      if (
        value.assetId &&
        getAsset(db, userId, value.assetId).status === 'retired'
      ) {
        result.skippedRetiredAssets += 1;
        continue;
      }
      if (!generate(value, due)) break;
      const step = value.intervalDays * DAY;
      const following = nextOccurrence(due + step, value.intervalDays, now);
      result.skippedOccurrences += (following - (due + step)) / step;
      due = following;
      // Lead time is shorter than the interval, so at most one future occurrence is pending.
      if (pending(value, due)) {
        if (!generate(value, due)) break;
        due += step;
      }
      db.prepare(
        'UPDATE maintenance_schedules SET next_due_at = ?, last_generated_at = ?, updated_at = ?, version = version + 1 WHERE id = ?'
      ).run(new Date(due).toISOString(), stamp, stamp, value.id);
    }
    if (result.generated.length)
      audit(
        db,
        userId,
        'maintenance_schedule.run',
        null,
        { generated: result.generated.length },
        now
      );
    return result;
  });
}
