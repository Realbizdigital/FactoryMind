import type { DatabaseSync } from 'node:sqlite';
import { addWeeks, isoWeekOf, weekStart } from '@/lib/iso-week';
import { classifyWork, COMPLIANCE_WINDOW_SHARE } from '@/lib/scorecard';
import { slaFromRow } from '../sla';
import {
  DAY,
  HOUR,
  mean,
  median,
  percent,
  type Reading,
  reading,
  round,
  type Span,
  text,
  WEEK,
} from './readings';

/**
 * Labor hours on planned, reactive and other work, by whether each order was on the
 * weekly schedule when its work began.
 */
export function workMix(db: DatabaseSync, userId: string, span: Span) {
  const rows = db
    .prepare(
      'SELECT w.maintenance_type, w.estimated_hours, w.scheduled_week, w.sla_responded_at, w.schedule_id IS NOT NULL OR w.meter_plan_id IS NOT NULL AS from_plan, (SELECT min(f.performed_at) FROM labor_entries f WHERE f.user_id = w.user_id AND f.work_order_id = w.id) AS first_labor, sum(l.hours) AS hours FROM labor_entries l JOIN work_orders w ON w.id = l.work_order_id AND w.user_id = l.user_id WHERE l.user_id = ? AND l.performed_at >= ? AND l.performed_at <= ? GROUP BY w.id'
    )
    .all(userId, span.since, span.until);
  const hours = { planned: 0, reactive: 0, unestimated: 0 };
  for (const row of rows) {
    // Work began at the earlier of its first start, which reopening does not erase, and
    // the first labor booked.
    const firstLabor = String(row.first_labor);
    const firstStart = text(row.sla_responded_at);
    const kind = classifyWork({
      maintenanceType: text(row.maintenance_type),
      fromPlan: Number(row.from_plan) === 1,
      estimatedHours:
        row.estimated_hours === null ? null : Number(row.estimated_hours),
      scheduledWeek: text(row.scheduled_week),
      beganAt:
        firstStart !== null && firstStart < firstLabor
          ? firstStart
          : firstLabor,
    });
    hours[kind] += Number(row.hours);
  }
  const total = hours.planned + hours.reactive + hours.unestimated;
  const empty = 'No labor was booked in this period.';
  return {
    plannedWork: reading(
      percent(hours.planned, total),
      { plannedHours: hours.planned, laborHours: total },
      empty
    ),
    reactiveWork: reading(
      percent(hours.reactive, total),
      { reactiveHours: hours.reactive, unestimatedHours: hours.unestimated },
      empty
    ),
  };
}

/** The ISO weeks that begin in the window; a quarter has at most 14. */
function weeksBeginning(span: Span) {
  const weeks: string[] = [];
  let week = isoWeekOf(span.from);
  if (weekStart(week)! < span.from) week = addWeeks(week, 1);
  for (; weekStart(week)! <= span.to; week = addWeeks(week, 1))
    weeks.push(week);
  return weeks;
}

/**
 * Schedule compliance of the orders scheduled for the weeks that begin in the window,
 * judged now: an open order counts as missed once its week has ended.
 */
export function scheduleCompliance(
  db: DatabaseSync,
  userId: string,
  span: Span,
  now: number
) {
  const weeks = weeksBeginning(span);
  const rows = weeks.length
    ? db
        .prepare(
          `SELECT scheduled_week, completed_at FROM work_orders WHERE user_id = ? AND status != 'cancelled' AND scheduled_week IN (${weeks.map(() => '?').join(', ')})`
        )
        .all(userId, ...weeks)
    : [];
  const counts = { onTime: 0, late: 0, pending: 0 };
  for (const row of rows) {
    const weekEnd = weekStart(String(row.scheduled_week))! + WEEK;
    if (row.completed_at !== null)
      counts[
        Date.parse(String(row.completed_at)) < weekEnd ? 'onTime' : 'late'
      ]++;
    else counts[weekEnd <= now ? 'late' : 'pending']++;
  }
  return reading(
    percent(counts.onTime, counts.onTime + counts.late),
    counts,
    'No work order was scheduled for a week beginning in this period, or every one is still within its week.'
  );
}

/**
 * PM compliance of the preventive and inspection orders due in the window, judged now: an
 * open order counts as missed once its allowance has passed.
 */
export function pmCompliance(
  db: DatabaseSync,
  userId: string,
  span: Span,
  now: number
) {
  const planned = db
    .prepare(
      "SELECT w.due_at, w.completed_at, s.interval_days FROM work_orders w LEFT JOIN maintenance_schedules s ON s.id = w.schedule_id AND s.user_id = w.user_id WHERE w.user_id = ? AND w.status != 'cancelled' AND w.maintenance_type IN ('preventive','inspection') AND w.due_at >= ? AND w.due_at <= ?"
    )
    .all(userId, span.since, span.until);
  const pm = { onTime: 0, late: 0, pending: 0 };
  for (const row of planned) {
    const allowance =
      row.interval_days === null
        ? 0
        : Number(row.interval_days) * COMPLIANCE_WINDOW_SHARE * DAY;
    const deadline = Date.parse(String(row.due_at)) + allowance;
    if (row.completed_at !== null)
      pm[
        Date.parse(String(row.completed_at)) <= deadline ? 'onTime' : 'late'
      ]++;
    else pm[deadline < now ? 'late' : 'pending']++;
  }
  return reading(
    percent(pm.onTime, pm.onTime + pm.late),
    pm,
    'No preventive work or inspection was due in this period, or what was due is still within its allowance.'
  );
}

/**
 * Work orders open or in progress at the end of the window: their estimated hours against
 * the weekly hours of the crew, and their age. Orders completed or cancelled later were
 * still open then. The crew is the technicians active now, with their current hours.
 */
export function backlog(db: DatabaseSync, userId: string, span: Span) {
  const end = span.until;
  const open = db
    .prepare(
      "SELECT count(*) AS orders, coalesce(sum(estimated_hours), 0) AS hours, count(*) FILTER (WHERE estimated_hours IS NULL) AS unestimated, avg(julianday(?) - julianday(created_at)) AS mean_days, max(julianday(?) - julianday(created_at)) AS oldest_days, count(*) FILTER (WHERE julianday(?) - julianday(created_at) > 30) AS old FROM work_orders WHERE user_id = ? AND created_at <= ? AND (status IN ('open','in_progress') OR (status = 'completed' AND completed_at > ?) OR (status = 'cancelled' AND updated_at > ?))"
    )
    .get(end, end, end, userId, end, end, end)!;
  const crewHours = Number(
    db
      .prepare(
        'SELECT coalesce(sum(weekly_hours), 0) AS hours FROM technicians WHERE user_id = ? AND active = 1'
      )
      .get(userId)!.hours
  );
  const orders = Number(open.orders);
  const hours = Number(open.hours);
  const unestimated = Number(open.unestimated);
  return {
    backlogWeeks: reading(
      crewHours > 0 && (unestimated < orders || orders === 0)
        ? hours / crewHours
        : null,
      { openOrders: orders, estimatedHours: hours, unestimated, crewHours },
      crewHours > 0
        ? 'None of the work orders open at the end of this period has an estimate.'
        : 'No active technician has weekly hours, so there is no crew to measure the backlog against.'
    ),
    backlogAge: reading(
      orders ? Number(open.mean_days) : null,
      {
        oldestDays: orders ? Number(open.oldest_days) : null,
        olderThan30Days: Number(open.old),
      },
      'No work order was open at the end of this period.'
    ),
  };
}

/**
 * Hours from opening to first start of the reactive work first started in the window, as
 * the service-level response clock records them, and how many of those that ran the
 * clock met their priority's target.
 */
export function responseTime(
  db: DatabaseSync,
  userId: string,
  span: Span,
  now: number
): Reading {
  const rows = db
    .prepare(
      "SELECT created_at, status, sla_response_due_at, sla_responded_at, sla_response_breached_at, sla_resolution_due_at, sla_resolved_at, sla_resolution_breached_at FROM work_orders WHERE user_id = ? AND (maintenance_type IS NULL OR maintenance_type = 'corrective') AND sla_responded_at >= ? AND sla_responded_at <= ?"
    )
    .all(userId, span.since, span.until);
  const hours = rows.map(
    (row) =>
      (Date.parse(String(row.sla_responded_at)) -
        Date.parse(String(row.created_at))) /
      HOUR
  );
  const states = rows
    .map((row) => slaFromRow(row, now).response?.state)
    .filter((state) => state !== undefined);
  const met = states.filter((state) => state === 'met').length;
  const withinTarget = percent(met, states.length);
  return {
    ...reading(
      mean(hours),
      {
        started: rows.length,
        medianHours: median(hours),
        measured: states.length,
        withinTargetPercent: withinTarget,
      },
      'No corrective or unclassified work order was first started in this period.'
    ),
    withinTarget: round(withinTarget),
  };
}
