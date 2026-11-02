import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import type {
  meterPlanFiltersSchema,
  meterPlanPatchSchema,
  meterPlanSchema,
} from '../contracts';
import { audit } from '../audit';
import { transaction } from '../database';
import { ApiError, notFound, versionConflict } from '../errors';
import { getAsset } from './assets';
import { appendChecklist } from './checklists';
import { readingOf } from './readings';
import { craftId, nextCraftId } from './technicians';
import { countOrders, insertOrder, WORK_ORDER_LIMIT } from './work-orders';

/**
 * Usage-based maintenance: service an asset every N units of a counter it reports in
 * telemetry, such as run hours, cycles or strokes. Plans are evaluated while telemetry is
 * stored, so the work order opens as soon as the counter crosses the threshold.
 */
export const METER_PLAN_LIMIT = 500;

export type MeterPlan = {
  id: string;
  assetId: string;
  title: string;
  description: string;
  priority: string;
  maintenanceType: 'preventive' | 'inspection';
  metric: string;
  interval: number;
  lead: number;
  nextDue: number;
  lastValue: number | null;
  lastReadingAt: string | null;
  lastGeneratedAt: string | null;
  /** How much of the current interval has been used, 0-100; null before the first reading. */
  usedPercent: number | null;
  active: boolean;
  checklist: { description: string; required: boolean }[];
  /** The craft and hours estimate each generated work order starts with. */
  craft: string | null;
  estimatedHours: number | null;
  version: number;
  createdAt: string;
  updatedAt: string;
};

/** Plan columns and the default craft's current name, for queries over `meter_plans p`. */
const SELECT_PLAN =
  'SELECT p.*, c.name AS craft_name FROM meter_plans p LEFT JOIN crafts c ON c.id = p.craft_id AND c.user_id = p.user_id';
function plan(row: Record<string, unknown>): MeterPlan {
  const interval = Number(row.interval);
  const nextDue = Number(row.next_due);
  const lastValue = row.last_value === null ? null : Number(row.last_value);
  return {
    id: String(row.id),
    assetId: String(row.asset_id),
    title: String(row.title),
    description: String(row.description),
    priority: String(row.priority),
    maintenanceType: String(
      row.maintenance_type
    ) as MeterPlan['maintenanceType'],
    metric: String(row.metric),
    interval,
    lead: Number(row.lead),
    nextDue,
    lastValue,
    lastReadingAt:
      row.last_reading_at === null ? null : String(row.last_reading_at),
    lastGeneratedAt:
      row.last_generated_at === null ? null : String(row.last_generated_at),
    usedPercent:
      lastValue === null
        ? null
        : Math.round(
            Math.min(
              100,
              Math.max(0, ((lastValue - (nextDue - interval)) / interval) * 100)
            ) * 10
          ) / 10,
    active: Number(row.active) === 1,
    checklist: JSON.parse(String(row.checklist_json)),
    craft: row.craft_name == null ? null : String(row.craft_name),
    estimatedHours:
      row.estimated_hours == null ? null : Number(row.estimated_hours),
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function getMeterPlan(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare(SELECT_PLAN + ' WHERE p.id = ? AND p.user_id = ?')
    .get(id, userId);
  if (!row) throw notFound();
  return plan(row);
}

export function listMeterPlans(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof meterPlanFiltersSchema>
) {
  const where = ['p.user_id = ?'];
  const args: SQLInputValue[] = [userId];
  if (filters.assetId) {
    where.push('p.asset_id = ?');
    args.push(filters.assetId);
  }
  if (filters.active) {
    where.push('p.active = ?');
    args.push(filters.active === 'true' ? 1 : 0);
  }
  const clause = where.join(' AND ');
  return {
    items: db
      .prepare(
        `${SELECT_PLAN} WHERE ${clause} ORDER BY p.created_at DESC, p.id DESC LIMIT ? OFFSET ?`
      )
      .all(...args, filters.limit, filters.offset)
      .map(plan),
    total: Number(
      db
        .prepare(`SELECT count(*) AS total FROM meter_plans p WHERE ${clause}`)
        .get(...args)!.total
    ),
    limit: filters.limit,
    offset: filters.offset,
  };
}

/** The newest stored value of a reading for an asset, if any. */
function latestReading(
  db: DatabaseSync,
  userId: string,
  assetId: string,
  metric: string
) {
  const row = db
    .prepare(
      "SELECT json_extract(readings_json, '$.' || json_quote(?)) AS value, recorded_at FROM telemetry WHERE user_id = ? AND asset_id = ? AND json_type(readings_json, '$.' || json_quote(?)) IN ('integer','real') ORDER BY recorded_at DESC LIMIT 1"
    )
    .get(metric, userId, assetId, metric);
  return row ? { value: Number(row.value), at: String(row.recorded_at) } : null;
}

export function createMeterPlan(
  db: DatabaseSync,
  userId: string,
  input: z.infer<typeof meterPlanSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const asset = getAsset(db, userId, input.assetId);
    if (asset.status === 'retired')
      throw new ApiError(
        409,
        'ASSET_RETIRED',
        'Retired assets cannot get new maintenance plans.'
      );
    const count = Number(
      db
        .prepare('SELECT count(*) AS total FROM meter_plans WHERE user_id = ?')
        .get(userId)!.total
    );
    if (count >= METER_PLAN_LIMIT)
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        `An account can have at most ${METER_PLAN_LIMIT} usage-based plans.`
      );
    const craft = input.craft ? craftId(db, userId, input.craft) : null;
    const latest = latestReading(db, userId, asset.id, input.metric);
    const nextDue = input.nextDue ?? (latest?.value ?? 0) + input.interval;
    const id = randomUUID();
    const stamp = new Date(now).toISOString();
    db.prepare(
      'INSERT INTO meter_plans (id, user_id, asset_id, title, description, priority, maintenance_type, metric, interval, lead, next_due, last_value, last_reading_at, active, checklist_json, craft_id, estimated_hours, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)'
    ).run(
      id,
      userId,
      asset.id,
      input.title,
      input.description,
      input.priority,
      input.maintenanceType,
      input.metric,
      input.interval,
      input.lead,
      nextDue,
      latest?.value ?? null,
      latest?.at ?? null,
      input.active ? 1 : 0,
      JSON.stringify(input.checklist),
      craft,
      input.estimatedHours ?? null,
      stamp,
      stamp
    );
    audit(db, userId, 'meter_plan.created', id, { metric: input.metric }, now);
    return getMeterPlan(db, userId, id);
  });
}

export function patchMeterPlan(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof meterPlanPatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getMeterPlan(db, userId, id);
    if (old.version !== input.version)
      throw versionConflict(
        old.version,
        'This plan changed. Reload before editing.'
      );
    const interval = input.interval ?? old.interval;
    const lead = input.lead ?? old.lead;
    if (lead >= interval)
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'lead must be smaller than interval.'
      );
    const stored = db
      .prepare('SELECT craft_id FROM meter_plans WHERE id = ? AND user_id = ?')
      .get(id, userId)!;
    const stamp = new Date(now).toISOString();
    db.prepare(
      'UPDATE meter_plans SET title = ?, description = ?, priority = ?, maintenance_type = ?, interval = ?, lead = ?, next_due = ?, cycle = cycle + ?, active = ?, checklist_json = ?, craft_id = ?, estimated_hours = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(
      input.title ?? old.title,
      input.description ?? old.description,
      input.priority ?? old.priority,
      input.maintenanceType ?? old.maintenanceType,
      interval,
      lead,
      input.nextDue ?? old.nextDue,
      // A rescheduled service point starts a new cycle, so it can open an order again.
      input.nextDue !== undefined && input.nextDue !== old.nextDue ? 1 : 0,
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
      stamp,
      id,
      userId
    );
    audit(
      db,
      userId,
      'meter_plan.updated',
      id,
      { version: old.version + 1 },
      now
    );
    return getMeterPlan(db, userId, id);
  });
}

const format = (value: number) =>
  Number.isInteger(value) ? String(value) : value.toFixed(2);

/**
 * Inside the telemetry transaction: move each active plan's counter forward to the newest
 * reading and open a work order when it reaches the next service point (less the lead).
 * Older, late-arriving readings never move a counter back. A counter that drops (a
 * replaced meter or controller reset) keeps the distance remaining to the next service.
 * One order is opened per crossing; service points the counter skipped entirely are
 * counted, not backfilled. The account work-order limit skips generation, never ingestion.
 */
export function evaluateMeterPlans(
  db: DatabaseSync,
  userId: string,
  assetId: string,
  samples: { recordedAt: string; readings: Record<string, number> }[],
  now: number
) {
  const rows = db
    .prepare(
      SELECT_PLAN + ' WHERE p.user_id = ? AND p.asset_id = ? AND p.active = 1'
    )
    .all(userId, assetId);
  let opened = 0;
  for (const row of rows) {
    const current = plan(row);
    // Orders are unique per plan, cycle and service point; a counter reset starts a cycle.
    let cycle = Number(row.cycle);
    let newest: { value: number; at: string } | null = null;
    for (const sample of samples) {
      const value = readingOf(sample.readings, current.metric);
      if (value === undefined) continue;
      const at = new Date(sample.recordedAt).toISOString();
      if (!newest || at > newest.at) newest = { value, at };
    }
    if (!newest) continue;
    if (current.lastReadingAt && newest.at <= current.lastReadingAt) continue;
    let nextDue = current.nextDue;
    if (current.lastValue !== null && newest.value < current.lastValue) {
      nextDue = newest.value + Math.max(0, current.nextDue - current.lastValue);
      cycle += 1;
      audit(
        db,
        userId,
        'meter_plan.counter_reset',
        current.id,
        { from: current.lastValue, to: newest.value },
        now
      );
    }
    let generatedAt: string | null = null;
    let skipped = 0;
    const open = (due: number) => {
      if (
        db
          .prepare(
            'SELECT 1 FROM work_orders WHERE meter_plan_id = ? AND meter_cycle = ? AND meter_due = ?'
          )
          .get(current.id, cycle, due)
      )
        return;
      if (countOrders(db, userId) >= WORK_ORDER_LIMIT) return;
      const orderId = insertOrder(
        db,
        userId,
        {
          assetId,
          title: current.title,
          description:
            (current.description ? current.description + '\n\n' : '') +
            `Due at ${current.metric} ${format(due)}; reading ${format(newest!.value)} at ${newest!.at}.`,
          priority: current.priority as 'medium',
          maintenanceType: current.maintenanceType,
          // The plan's craft stays on its orders even after the craft is retired.
          craftId: row.craft_id === null ? null : String(row.craft_id),
          estimatedHours: current.estimatedHours,
        },
        now
      );
      db.prepare(
        'UPDATE work_orders SET meter_plan_id = ?, meter_cycle = ?, meter_due = ? WHERE id = ?'
      ).run(current.id, cycle, due, orderId);
      appendChecklist(db, userId, orderId, current.checklist, now);
      audit(
        db,
        userId,
        'work_order.created',
        orderId,
        { source: 'meter_plan' },
        now
      );
      generatedAt = new Date(now).toISOString();
      opened += 1;
    };
    if (newest.value >= nextDue - current.lead) {
      open(nextDue);
      nextDue += current.interval;
      if (newest.value >= nextDue) {
        // Arithmetic, not a loop: one reading may cross billions of service points.
        skipped = Math.floor((newest.value - nextDue) / current.interval) + 1;
        nextDue += skipped * current.interval;
        // Correct floating-point rounding at the boundary (the interval is at least 0.001,
        // so each step moves a counter of up to 1e12).
        for (let step = 0; step < 3 && nextDue <= newest.value; step += 1) {
          nextDue += current.interval;
          skipped += 1;
        }
      }
      // The lead is shorter than the interval, so at most one more point is in reach.
      if (newest.value >= nextDue - current.lead) {
        open(nextDue);
        nextDue += current.interval;
      }
    }
    db.prepare(
      'UPDATE meter_plans SET next_due = ?, cycle = ?, last_value = ?, last_reading_at = ?, last_generated_at = coalesce(?, last_generated_at) WHERE id = ?'
    ).run(nextDue, cycle, newest.value, newest.at, generatedAt, current.id);
    if (skipped)
      audit(
        db,
        userId,
        'meter_plan.points_skipped',
        current.id,
        { skipped },
        now
      );
  }
  return { opened };
}
