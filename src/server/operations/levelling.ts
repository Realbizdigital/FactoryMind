import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import type { RiskClass } from '@/lib/criticality';
import { isoWeekOf } from '@/lib/iso-week';
import type { scheduleLevelSchema } from '../contracts';
import { audit } from '../audit';
import { transaction } from '../database';
import { ApiError } from '../errors';
import { consumeLimits } from '../rate-limit';
import {
  buildCapacity,
  HOURS_EPSILON,
  loadPlanning,
  type CapacityReport,
  type Planning,
  type PlannedOrder,
} from './capacity';
import { auditScheduledWeek } from './work-orders';

/**
 * Schedule levelling: place open work into the weeks of the horizon, most urgent first,
 * without taking any week over its capacity.
 *
 * - Levelled work is open (not started), has an estimate, is unassigned or assigned to an
 *   active technician, and has no week, a week that has ended or a week in the horizon.
 *   Everything else scheduled in the horizon stays put and its hours are taken first.
 * - Orders go in order of priority, then their asset's criticality class (A, B, C, then
 *   work on no assessed asset), then due date (undated last), then age. Each must fit its
 *   craft's hours, its assignee's hours and the crew's hours that week.
 * - An order keeps its week when it still fits there and is not after its due week.
 *   Otherwise it goes to the earliest week with room on or before its due week, then to
 *   its own week if that still fits, then to the earliest week with room at all (late).
 * - Work that fits nowhere leaves the horizon: an order scheduled in it loses its week.
 */
export const LEVEL_ORDER_LIMIT = 500;

export type LevelChange = {
  workOrderId: string;
  title: string;
  priority: string;
  riskClass: RiskClass | null;
  craft: string | null;
  assigneeId: string | null;
  estimatedHours: number;
  dueAt: string | null;
  fromWeek: string | null;
  toWeek: string | null;
  /** The new week is after the week the order is due. */
  late: boolean;
  /** The order version the change was planned against. */
  version: number;
};
export type LevelUnplaced = {
  workOrderId: string;
  title: string;
  priority: string;
  riskClass: RiskClass | null;
  craft: string | null;
  estimatedHours: number;
  dueAt: string | null;
  week: string | null;
  /** `too_large`: more hours than its craft, assignee or crew has in a week. */
  reason: 'too_large' | 'no_room';
};
export type LevelResult = {
  applied: boolean;
  planId: string;
  weeks: string[];
  changes: LevelChange[];
  unplaced: LevelUnplaced[];
  /** Levelled orders that end up after the week they are due. */
  late: number;
  skipped: { unestimated: number; inactiveAssignee: number; overLimit: number };
  /** The load once the changes are made. */
  capacity: CapacityReport;
};

const PRIORITY: Record<string, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};
/** Among work of one priority, work on the assets whose failure costs most goes first. */
const RISK: Record<RiskClass, number> = { A: 0, B: 1, C: 2 };
const riskRank = (order: PlannedOrder) =>
  order.riskClass === null ? 3 : RISK[order.riskClass];
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Most urgent first: priority, then risk class, then due date with undated work last, then age. */
function byUrgency(a: PlannedOrder, b: PlannedOrder) {
  return (
    PRIORITY[a.priority] - PRIORITY[b.priority] ||
    riskRank(a) - riskRank(b) ||
    (a.dueAt === b.dueAt
      ? 0
      : a.dueAt === null
        ? 1
        : b.dueAt === null
          ? -1
          : compare(a.dueAt, b.dueAt)) ||
    compare(a.createdAt, b.createdAt) ||
    compare(a.id, b.id)
  );
}

/** Hours already taken in one week, by the crew, each craft and each technician. */
type WeekLoad = {
  crew: number;
  crafts: Map<string, number>;
  technicians: Map<string, number>;
};
const emptyWeek = (): WeekLoad => ({
  crew: 0,
  crafts: new Map(),
  technicians: new Map(),
});
function take(load: WeekLoad, order: PlannedOrder) {
  const hours = order.estimatedHours ?? 0;
  load.crew += hours;
  if (order.craftId !== null)
    load.crafts.set(
      order.craftId,
      (load.crafts.get(order.craftId) ?? 0) + hours
    );
  if (order.assigneeId !== null)
    load.technicians.set(
      order.assigneeId,
      (load.technicians.get(order.assigneeId) ?? 0) + hours
    );
}

/** The open work levelling may move, most urgent first, and what it leaves alone. */
function levelledWork(planning: Planning) {
  const last = planning.weeks.at(-1)!;
  const skipped = { unestimated: 0, inactiveAssignee: 0, overLimit: 0 };
  const candidates: PlannedOrder[] = [];
  for (const order of planning.orders) {
    if (order.status !== 'open' || (order.week !== null && order.week > last))
      continue;
    if (order.estimatedHours === null) skipped.unestimated += 1;
    else if (
      order.assigneeId !== null &&
      !planning.technicians.get(order.assigneeId)!.active
    )
      skipped.inactiveAssignee += 1;
    else candidates.push(order);
  }
  candidates.sort(byUrgency);
  skipped.overLimit = Math.max(0, candidates.length - LEVEL_ORDER_LIMIT);
  return { levelled: candidates.slice(0, LEVEL_ORDER_LIMIT), skipped };
}

/** The levelled schedule for `planning`, without writing anything. */
export function levelPlan(planning: Planning) {
  const { weeks, crafts, technicians, crewHours } = planning;
  const last = weeks.at(-1)!;
  const { levelled, skipped } = levelledWork(planning);
  const moving = new Set(levelled.map((order) => order.id));
  // Work that stays where it is takes its hours first.
  const load = weeks.map(emptyWeek);
  for (const order of planning.orders) {
    const index = order.week === null ? -1 : weeks.indexOf(order.week);
    if (index >= 0 && !moving.has(order.id)) take(load[index], order);
  }
  /** Whether the order fits what the crew, its craft and its assignee have left. */
  const fitsIn = (order: PlannedOrder, week: WeekLoad) => {
    const room = (taken: number, available: number) =>
      taken + order.estimatedHours! <= available + HOURS_EPSILON;
    return (
      room(week.crew, crewHours) &&
      (order.craftId === null ||
        room(
          week.crafts.get(order.craftId) ?? 0,
          crafts.get(order.craftId)!.hours
        )) &&
      (order.assigneeId === null ||
        room(
          week.technicians.get(order.assigneeId) ?? 0,
          technicians.get(order.assigneeId)!.weeklyHours
        ))
    );
  };
  const craftName = (order: PlannedOrder) =>
    order.craftId === null ? null : crafts.get(order.craftId)!.name;

  const changes: LevelChange[] = [];
  const unplaced: LevelUnplaced[] = [];
  const placed = new Map<string, string | null>();
  let late = 0;
  for (const order of levelled) {
    const current = order.week === null ? -1 : weeks.indexOf(order.week);
    // The last horizon week on or before the due week; -1 when it is already past.
    const due =
      order.dueAt === null ? last : isoWeekOf(Date.parse(order.dueAt));
    const latest = weeks.filter((week) => week <= due).length - 1;
    const fitting = weeks
      .map((_, index) => index)
      .filter((index) => fitsIn(order, load[index]));
    const fits = fitting.includes(current);
    const choice =
      fits && current <= latest
        ? current
        : (fitting.find((index) => index <= latest) ??
          (fits ? current : fitting[0]));
    let week: string | null;
    if (choice === undefined) {
      // Out of the horizon: work scheduled in it loses its week; other work keeps its own.
      week = current >= 0 ? null : order.week;
      unplaced.push({
        workOrderId: order.id,
        title: order.title,
        priority: order.priority,
        riskClass: order.riskClass,
        craft: craftName(order),
        estimatedHours: order.estimatedHours!,
        dueAt: order.dueAt,
        week: order.week,
        reason: fitsIn(order, emptyWeek()) ? 'no_room' : 'too_large',
      });
    } else {
      take(load[choice], order);
      week = weeks[choice];
      if (choice > latest) late += 1;
    }
    placed.set(order.id, week);
    if (week !== order.week)
      changes.push({
        workOrderId: order.id,
        title: order.title,
        priority: order.priority,
        riskClass: order.riskClass,
        craft: craftName(order),
        assigneeId: order.assigneeId,
        estimatedHours: order.estimatedHours!,
        dueAt: order.dueAt,
        fromWeek: order.week,
        toWeek: week,
        late: choice !== undefined && choice > latest,
        version: order.version,
      });
  }
  const planId = createHash('sha256')
    .update(
      JSON.stringify([
        weeks,
        changes.map((change) => [
          change.workOrderId,
          change.version,
          change.toWeek,
        ]),
      ])
    )
    .digest('hex');
  return {
    planId,
    weeks,
    changes,
    unplaced,
    late,
    skipped,
    orders: planning.orders.map((order) =>
      placed.has(order.id) ? { ...order, week: placed.get(order.id)! } : order
    ),
  };
}

/**
 * Applied levellings per caller (an API token, or a signed-in person in any workspace) and
 * hour. Each is a bulk rewrite of the schedule, so it is budgeted apart from the API's
 * per-request limit; proposals write nothing and are not counted.
 */
export const LEVEL_APPLY_RATE = { maximum: 30, windowMs: 3600000 };
/**
 * Applied levellings per workspace and hour from every caller together, since each one
 * rewrites the same schedule and audits every order it moves. Four callers' budgets, so
 * no one member or token can use it up for the others.
 */
export const LEVEL_APPLY_WORKSPACE_RATE = { maximum: 120, windowMs: 3600000 };

/**
 * Propose a levelled schedule, or with `apply` write it: in one transaction, only when it
 * is still exactly the proposal the caller saw (its planId), with a version check and an
 * audit event for every order that moves.
 */
export function levelSchedule(
  db: DatabaseSync,
  userId: string,
  caller: string,
  input: z.infer<typeof scheduleLevelSchema>,
  now = Date.now()
): LevelResult {
  if (input.apply)
    consumeLimits(
      db,
      caller,
      [
        { scope: 'schedule-level', ...LEVEL_APPLY_RATE },
        {
          scope: 'schedule-level-workspace',
          subject: userId,
          ...LEVEL_APPLY_WORKSPACE_RATE,
        },
      ],
      now
    );
  const run = () => {
    const planning = loadPlanning(db, userId, input.weeks, now);
    const plan = levelPlan(planning);
    if (input.apply) {
      if (plan.planId !== input.planId)
        throw new ApiError(
          409,
          'VERSION_CONFLICT',
          'Work orders or the crew changed since this schedule was proposed. Preview it again.'
        );
      write(db, userId, plan, now);
    }
    return {
      applied: input.apply,
      planId: plan.planId,
      weeks: plan.weeks,
      changes: plan.changes,
      unplaced: plan.unplaced,
      late: plan.late,
      skipped: plan.skipped,
      capacity: buildCapacity(planning, plan.orders),
    };
  };
  return input.apply ? transaction(db, run) : run();
}

function write(
  db: DatabaseSync,
  userId: string,
  plan: ReturnType<typeof levelPlan>,
  now: number
) {
  if (!plan.changes.length) return;
  const stamp = new Date(now).toISOString();
  const update = db.prepare(
    'UPDATE work_orders SET scheduled_week = ?, version = version + 1, updated_at = ? WHERE id = ? AND user_id = ? AND version = ?'
  );
  // The plan was read in this transaction, so a version mismatch would be a defect rather
  // than a race; refuse it instead of writing over another change.
  for (const change of plan.changes) {
    if (
      update.run(
        change.toWeek,
        stamp,
        change.workOrderId,
        userId,
        change.version
      ).changes !== 1
    )
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'A work order changed while the schedule was levelled. Preview it again.'
      );
    auditScheduledWeek(
      db,
      userId,
      change.workOrderId,
      change.toWeek,
      change.fromWeek,
      now,
      { levelled: true }
    );
  }
  audit(
    db,
    userId,
    'work_schedule.levelled',
    null,
    {
      weeks: plan.weeks.length,
      changed: plan.changes.length,
      unplaced: plan.unplaced.length,
    },
    now
  );
}
