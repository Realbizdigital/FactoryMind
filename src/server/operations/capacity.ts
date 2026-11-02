import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import type { RiskClass } from '@/lib/criticality';
import { addWeeks, isoWeekOf, weekStart } from '@/lib/iso-week';
import type { capacityFiltersSchema } from '../contracts';

/**
 * Maintenance capacity by ISO week: the hours each craft, each technician and the whole
 * crew have, against the estimated hours of open and in-progress work scheduled in that
 * week, from the current week on.
 *
 * - A technician's weekly hours are shared equally among the active crafts they hold, so
 *   crafts add up to the crew and someone who holds two crafts is never counted twice.
 *   Inactive technicians and retired crafts have no hours.
 * - Work that names no craft can be done by anyone, so only the crew total bounds it.
 * - Every week counts in full, the current one included.
 * - Work without an estimate counts as 0 hours and is reported as unestimated.
 * - The backlog is open work with no week, or a week that has already ended.
 */
/** Hours compare within this margin, so sums of fractional shares do not tip a week over. */
export const HOURS_EPSILON = 1e-6;
const round = (value: number, digits = 2) =>
  Math.round(value * 10 ** digits) / 10 ** digits;
const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

export type CapacityCell = {
  week: string;
  /** null for work with no craft, which anyone in the crew can do. */
  availableHours: number | null;
  plannedHours: number;
  orders: number;
  overloaded: boolean;
};
export type CapacityWarning = {
  code:
    | 'craft_unstaffed'
    | 'assignee_inactive'
    | 'unestimated'
    | 'past_week'
    | 'crew_overloaded'
    | 'craft_overloaded'
    | 'technician_overloaded';
  week: string | null;
  craft: string | null;
  technicianId: string | null;
  message: string;
};
export type CapacityReport = {
  weeks: { week: string; startsOn: string }[];
  /** The whole crew: every active technician's hours against all scheduled work. */
  totals: CapacityCell[];
  crafts: {
    craft: string | null;
    active: boolean;
    /** Active technicians who hold the craft. */
    technicians: number;
    load: CapacityCell[];
  }[];
  technicians: {
    id: string;
    name: string;
    active: boolean;
    weeklyHours: number;
    crafts: string[];
    load: CapacityCell[];
  }[];
  backlog: {
    orders: number;
    estimatedHours: number;
    unestimated: number;
    /** Orders still scheduled in a week that has ended. */
    pastWeek: number;
    /** Weeks the whole crew needs to clear the backlog; null without capacity. */
    crewWeeks: number | null;
    crafts: {
      craft: string | null;
      orders: number;
      estimatedHours: number;
      crewWeeks: number | null;
    }[];
  };
  /** Work scheduled after the horizon. */
  later: { orders: number; estimatedHours: number };
  warnings: CapacityWarning[];
};

/** An open or in-progress work order, as planning sees it. */
export type PlannedOrder = {
  id: string;
  title: string;
  priority: string;
  status: string;
  dueAt: string | null;
  createdAt: string;
  version: number;
  craftId: string | null;
  assigneeId: string | null;
  estimatedHours: number | null;
  week: string | null;
  /** The criticality class of the order's asset. */
  riskClass: RiskClass | null;
};
type CraftCapacity = {
  id: string;
  name: string;
  active: boolean;
  /** This craft's share of its technicians' weekly hours. */
  hours: number;
  technicians: number;
};
type TechnicianCapacity = {
  id: string;
  name: string;
  active: boolean;
  weeklyHours: number;
  /** Craft IDs held. */
  crafts: string[];
};
export type Planning = {
  /** The weeks planned, from the current one. */
  weeks: string[];
  /** Weekly hours of every active technician. */
  crewHours: number;
  /** Every craft and technician of the workspace, by name; bounded by their limits. */
  crafts: Map<string, CraftCapacity>;
  technicians: Map<string, TechnicianCapacity>;
  orders: PlannedOrder[];
};

/** The crew, the crafts and every open order of a workspace, for `weeks` from `now`. */
export function loadPlanning(
  db: DatabaseSync,
  userId: string,
  weeks: number,
  now: number
): Planning {
  const current = isoWeekOf(now);
  const crafts = new Map<string, CraftCapacity>(
    db
      .prepare('SELECT id, name, active FROM crafts WHERE user_id = ?')
      .all(userId)
      .map((row) => ({
        id: String(row.id),
        name: String(row.name),
        active: Number(row.active) === 1,
        hours: 0,
        technicians: 0,
      }))
      .sort(byName)
      .map((craft) => [craft.id, craft])
  );
  const links = db
    .prepare(
      'SELECT technician_id, craft_id FROM technician_crafts WHERE user_id = ?'
    )
    .all(userId);
  const held = new Map<string, string[]>();
  for (const link of links) {
    const id = String(link.technician_id);
    if (!held.has(id)) held.set(id, []);
    held.get(id)!.push(String(link.craft_id));
  }
  const technicians = new Map<string, TechnicianCapacity>(
    db
      .prepare(
        'SELECT t.id, coalesce(t.name, u.name) AS name, t.weekly_hours, t.active FROM technicians t LEFT JOIN users u ON u.id = t.member_id WHERE t.user_id = ?'
      )
      .all(userId)
      .map((row) => ({
        id: String(row.id),
        name: String(row.name),
        active: Number(row.active) === 1,
        weeklyHours: Number(row.weekly_hours),
        crafts: held.get(String(row.id)) ?? [],
      }))
      .sort(byName)
      .map((technician) => [technician.id, technician])
  );
  let crewHours = 0;
  for (const technician of technicians.values()) {
    if (!technician.active) continue;
    crewHours += technician.weeklyHours;
    const active = technician.crafts
      .map((id) => crafts.get(id)!)
      .filter((craft) => craft.active);
    for (const craft of active) {
      craft.hours += technician.weeklyHours / active.length;
      craft.technicians += 1;
    }
  }
  const orders = db
    .prepare(
      "SELECT w.id, w.title, w.priority, w.status, w.due_at, w.created_at, w.version, w.craft_id, w.assignee_id, w.estimated_hours, w.scheduled_week, c.risk_class FROM work_orders w LEFT JOIN asset_criticality c ON c.asset_id = w.asset_id AND c.user_id = w.user_id WHERE w.user_id = ? AND w.status IN ('open','in_progress')"
    )
    .all(userId)
    .map((row): PlannedOrder => ({
      id: String(row.id),
      title: String(row.title),
      priority: String(row.priority),
      status: String(row.status),
      dueAt: row.due_at === null ? null : String(row.due_at),
      createdAt: String(row.created_at),
      version: Number(row.version),
      craftId: row.craft_id === null ? null : String(row.craft_id),
      assigneeId: row.assignee_id === null ? null : String(row.assignee_id),
      estimatedHours:
        row.estimated_hours === null ? null : Number(row.estimated_hours),
      week: row.scheduled_week === null ? null : String(row.scheduled_week),
      riskClass:
        row.risk_class === null ? null : (String(row.risk_class) as RiskClass),
    }));
  return {
    weeks: Array.from({ length: weeks }, (_, index) =>
      addWeeks(current, index)
    ),
    crewHours,
    crafts,
    technicians,
    orders,
  };
}

type Load = { hours: number; orders: number };
const add = (load: Load, hours: number) => {
  load.hours += hours;
  load.orders += 1;
};
const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? '' : 's'}`;
const are = (count: number) => (count === 1 ? 'is' : 'are');

/** Where each order's hours fall: a week of the horizon, the backlog or later. */
function tally(planning: Planning, orders: PlannedOrder[]) {
  const { weeks, crafts, technicians } = planning;
  const last = weeks.at(-1)!;
  const empty = () => weeks.map((): Load => ({ hours: 0, orders: 0 }));
  const row = <K>(map: Map<K, Load[]>, key: K) => {
    if (!map.has(key)) map.set(key, empty());
    return map.get(key)!;
  };
  const result = {
    empty,
    totals: empty(),
    crafts: new Map<string | null, Load[]>(),
    technicians: new Map<string, Load[]>(),
    backlog: { hours: 0, orders: 0, unestimated: 0, pastWeek: 0 },
    backlogByCraft: new Map<string | null, Load>(),
    later: { hours: 0, orders: 0 },
    unstaffed: new Map<string, number>(),
    unestimated: 0,
    inactive: 0,
  };
  for (const order of orders) {
    const hours = order.estimatedHours ?? 0;
    if (order.week !== null && order.week > last) {
      add(result.later, hours);
      continue;
    }
    if (order.estimatedHours === null) result.unestimated += 1;
    if (order.assigneeId && !technicians.get(order.assigneeId)!.active)
      result.inactive += 1;
    if (order.craftId && crafts.get(order.craftId)!.hours <= HOURS_EPSILON)
      result.unstaffed.set(
        order.craftId,
        (result.unstaffed.get(order.craftId) ?? 0) + 1
      );
    const index = order.week === null ? -1 : weeks.indexOf(order.week);
    if (index < 0) {
      add(result.backlog, hours);
      if (order.estimatedHours === null) result.backlog.unestimated += 1;
      if (order.week !== null) result.backlog.pastWeek += 1;
      if (!result.backlogByCraft.has(order.craftId))
        result.backlogByCraft.set(order.craftId, { hours: 0, orders: 0 });
      add(result.backlogByCraft.get(order.craftId)!, hours);
      continue;
    }
    add(result.totals[index], hours);
    add(row(result.crafts, order.craftId)[index], hours);
    if (order.assigneeId)
      add(row(result.technicians, order.assigneeId)[index], hours);
  }
  return result;
}

/** Add up `orders` (by default the stored ones) against the crew's hours. */
export function buildCapacity(
  planning: Planning,
  orders = planning.orders
): CapacityReport {
  const { weeks, crafts, technicians, crewHours } = planning;
  const load = tally(planning, orders);
  const cells = (values: Load[], available: number | null) =>
    values.map((value, index): CapacityCell => ({
      week: weeks[index],
      availableHours: available === null ? null : round(available),
      plannedHours: round(value.hours),
      orders: value.orders,
      overloaded: available !== null && value.hours > available + HOURS_EPSILON,
    }));
  const craftRows: CapacityReport['crafts'] = [...crafts.values()]
    .filter(
      (craft) =>
        craft.active ||
        craft.hours > HOURS_EPSILON ||
        load.crafts.has(craft.id) ||
        load.backlogByCraft.has(craft.id)
    )
    .map((craft) => ({
      craft: craft.name,
      active: craft.active,
      technicians: craft.technicians,
      load: cells(load.crafts.get(craft.id) ?? load.empty(), craft.hours),
    }));
  if (load.crafts.has(null) || load.backlogByCraft.has(null))
    craftRows.push({
      craft: null,
      active: true,
      technicians: [...technicians.values()].filter((value) => value.active)
        .length,
      load: cells(load.crafts.get(null) ?? load.empty(), null),
    });
  const technicianRows: CapacityReport['technicians'] = [
    ...technicians.values(),
  ]
    .filter((value) => value.active || load.technicians.has(value.id))
    .map((value) => ({
      id: value.id,
      name: value.name,
      active: value.active,
      weeklyHours: value.weeklyHours,
      crafts: value.crafts
        .map((id) => crafts.get(id)!)
        .sort(byName)
        .map((craft) => craft.name),
      load: cells(
        load.technicians.get(value.id) ?? load.empty(),
        value.active ? value.weeklyHours : 0
      ),
    }));
  const crewWeeks = (hours: number, capacity: number) =>
    capacity > HOURS_EPSILON ? round(hours / capacity, 1) : null;
  const backlogCrafts = [...load.backlogByCraft.entries()].map(
    ([id, value]) => {
      const craft = id === null ? null : crafts.get(id)!;
      return {
        craft: craft?.name ?? null,
        orders: value.orders,
        estimatedHours: round(value.hours),
        crewWeeks: crewWeeks(value.hours, craft ? craft.hours : crewHours),
      };
    }
  );
  const report: CapacityReport = {
    weeks: weeks.map((week) => ({
      week,
      startsOn: new Date(weekStart(week)!).toISOString().slice(0, 10),
    })),
    totals: cells(load.totals, crewHours),
    crafts: craftRows,
    technicians: technicianRows,
    backlog: {
      orders: load.backlog.orders,
      estimatedHours: round(load.backlog.hours),
      unestimated: load.backlog.unestimated,
      pastWeek: load.backlog.pastWeek,
      crewWeeks: crewWeeks(load.backlog.hours, crewHours),
      // By craft name, with work that names no craft last.
      crafts: [
        ...backlogCrafts
          .filter((row) => row.craft !== null)
          .sort((a, b) => byName({ name: a.craft! }, { name: b.craft! })),
        ...backlogCrafts.filter((row) => row.craft === null),
      ],
    },
    later: {
      orders: load.later.orders,
      estimatedHours: round(load.later.hours),
    },
    warnings: [],
  };
  report.warnings = warnings(report, load, crafts);
  return report;
}

/** Work that cannot be planned as it stands first, then each week's overloads. */
function warnings(
  report: CapacityReport,
  load: ReturnType<typeof tally>,
  crafts: Planning['crafts']
) {
  const list: CapacityWarning[] = [];
  const warn = (
    code: CapacityWarning['code'],
    message: string,
    at: Partial<Pick<CapacityWarning, 'week' | 'craft' | 'technicianId'>> = {}
  ) =>
    list.push({
      code,
      week: at.week ?? null,
      craft: at.craft ?? null,
      technicianId: at.technicianId ?? null,
      message,
    });
  for (const [id, count] of load.unstaffed) {
    const craft = crafts.get(id)!.name;
    warn(
      'craft_unstaffed',
      `${plural(count, 'open order')} ${count === 1 ? 'needs' : 'need'} ${craft}, but no active technician has hours for it.`,
      { craft }
    );
  }
  if (load.inactive)
    warn(
      'assignee_inactive',
      `${plural(load.inactive, 'open order')} ${are(load.inactive)} assigned to inactive technicians. Reassign the work.`
    );
  if (load.unestimated)
    warn(
      'unestimated',
      `${plural(load.unestimated, 'open order')} ${load.unestimated === 1 ? 'has' : 'have'} no hours estimate and count as 0 hours.`
    );
  if (load.backlog.pastWeek)
    warn(
      'past_week',
      `${plural(load.backlog.pastWeek, 'open order')} ${are(load.backlog.pastWeek)} still scheduled in a week that has ended.`
    );
  report.weeks.forEach(({ week }, index) => {
    const crew = report.totals[index];
    if (crew.overloaded)
      warn(
        'crew_overloaded',
        `${week}: ${crew.plannedHours} h planned against ${crew.availableHours} h for the whole crew.`,
        { week }
      );
    for (const row of report.crafts) {
      const cell = row.load[index];
      if (cell.overloaded)
        warn(
          'craft_overloaded',
          `${week}: ${row.craft} has ${cell.plannedHours} h planned against ${cell.availableHours} h available.`,
          { week, craft: row.craft }
        );
    }
    for (const row of report.technicians) {
      const cell = row.load[index];
      if (cell.overloaded)
        warn(
          'technician_overloaded',
          `${week}: ${row.name} has ${cell.plannedHours} h planned against ${cell.availableHours} h available.`,
          { week, technicianId: row.id }
        );
    }
  });
  return list;
}

export function capacityReport(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof capacityFiltersSchema>,
  now = Date.now()
) {
  return buildCapacity(loadPlanning(db, userId, filters.weeks, now));
}
