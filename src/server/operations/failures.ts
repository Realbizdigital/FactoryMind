import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import type {
  failureCodeCreateSchema,
  failureCodePatchSchema,
  failureKinds,
  paretoFiltersSchema,
} from '../contracts';
import { audit } from '../audit';
import { transaction } from '../database';
import { ApiError, notFound } from '../errors';
import { getAsset } from './assets';

export type FailureKind = (typeof failureKinds)[number];

/**
 * A compact starting catalogue in the spirit of ISO 14224 failure modes, causes and
 * maintenance activities. Workspaces add their own codes next to these.
 */
export const standardFailureCodes: Record<FailureKind, [string, string][]> = {
  problem: [
    ['BRK', 'Breakdown'],
    ['LEAK', 'Leak'],
    ['NOISE', 'Abnormal noise'],
    ['VIB', 'Excessive vibration'],
    ['OVHT', 'Overheating'],
    ['ELEC', 'Electrical fault'],
    ['CTRL', 'Control or software fault'],
    ['PERF', 'Reduced output or quality'],
    ['STRUCT', 'Structural damage'],
  ],
  cause: [
    ['WEAR', 'Wear'],
    ['FATIGUE', 'Fatigue'],
    ['CORR', 'Corrosion'],
    ['CONTAM', 'Contamination'],
    ['LUBE', 'Lubrication'],
    ['MISALIGN', 'Misalignment'],
    ['LOOSE', 'Looseness'],
    ['OVERLOAD', 'Overload'],
    ['POWER', 'Power supply'],
    ['OPER', 'Operating error'],
    ['MAINT', 'Maintenance error'],
    ['DESIGN', 'Design'],
    ['UNKNOWN', 'Unknown'],
  ],
  remedy: [
    ['REPLACE', 'Replace'],
    ['REPAIR', 'Repair'],
    ['ADJUST', 'Adjust or align'],
    ['CLEAN', 'Clean'],
    ['LUBRICATE', 'Lubricate'],
    ['RESET', 'Reset or restart'],
    ['MODIFY', 'Modify'],
    ['INSPECT', 'Inspect only'],
    ['NONE', 'No action needed'],
  ],
};
export const CUSTOM_CODE_LIMIT = 300;

export type FailureCode = {
  id: string | null;
  kind: FailureKind;
  code: string;
  label: string;
  active: boolean;
  standard: boolean;
};

/** The workspace catalogue: standard codes followed by its own, by kind. */
export function failureCatalog(db: DatabaseSync, userId: string) {
  const custom = db
    .prepare(
      'SELECT * FROM failure_codes WHERE user_id = ? ORDER BY kind, code'
    )
    .all(userId)
    .map((row): FailureCode => ({
      id: String(row.id),
      kind: String(row.kind) as FailureKind,
      code: String(row.code),
      label: String(row.label),
      active: Number(row.active) === 1,
      standard: false,
    }));
  const items: FailureCode[] = [];
  for (const kind of ['problem', 'cause', 'remedy'] as FailureKind[]) {
    for (const [code, label] of standardFailureCodes[kind])
      items.push({ id: null, kind, code, label, active: true, standard: true });
    items.push(...custom.filter((entry) => entry.kind === kind));
  }
  return { items };
}

function labelFor(
  db: DatabaseSync,
  userId: string,
  kind: FailureKind,
  code: string
) {
  const standard = standardFailureCodes[kind].find(([value]) => value === code);
  if (standard) return { label: standard[1], active: true };
  const row = db
    .prepare(
      'SELECT label, active FROM failure_codes WHERE user_id = ? AND kind = ? AND code = ?'
    )
    .get(userId, kind, code);
  return row
    ? { label: String(row.label), active: Number(row.active) === 1 }
    : null;
}

/** Reject codes that are not in the workspace catalogue or have been retired. */
export function assertFailureCodes(
  db: DatabaseSync,
  userId: string,
  codes: Partial<Record<FailureKind, string | null | undefined>>
) {
  for (const kind of ['problem', 'cause', 'remedy'] as FailureKind[]) {
    const code = codes[kind];
    if (!code) continue;
    const found = labelFor(db, userId, kind, code);
    if (!found?.active)
      throw new ApiError(
        400,
        'UNKNOWN_FAILURE_CODE',
        `${code} is not an active ${kind} code in this workspace.`
      );
  }
}

export function createFailureCode(
  db: DatabaseSync,
  userId: string,
  input: z.infer<typeof failureCodeCreateSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    if (
      standardFailureCodes[input.kind].some(([code]) => code === input.code) ||
      db
        .prepare(
          'SELECT 1 FROM failure_codes WHERE user_id = ? AND kind = ? AND code = ?'
        )
        .get(userId, input.kind, input.code)
    )
      throw new ApiError(
        409,
        'CODE_EXISTS',
        `${input.code} already exists as a ${input.kind} code.`
      );
    const count = Number(
      db
        .prepare(
          'SELECT count(*) AS total FROM failure_codes WHERE user_id = ?'
        )
        .get(userId)!.total
    );
    if (count >= CUSTOM_CODE_LIMIT)
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        `A workspace can define at most ${CUSTOM_CODE_LIMIT} failure codes.`
      );
    const id = randomUUID();
    db.prepare(
      'INSERT INTO failure_codes (id, user_id, kind, code, label, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)'
    ).run(
      id,
      userId,
      input.kind,
      input.code,
      input.label,
      new Date(now).toISOString()
    );
    audit(
      db,
      userId,
      'failure_code.created',
      id,
      { kind: input.kind, code: input.code },
      now
    );
    return failureCatalog(db, userId).items.find((item) => item.id === id)!;
  });
}

/** Rename or retire a custom code. Retired codes stay on past work orders and reports. */
export function patchFailureCode(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof failureCodePatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const row = db
      .prepare('SELECT * FROM failure_codes WHERE id = ? AND user_id = ?')
      .get(id, userId);
    if (!row) throw notFound();
    db.prepare(
      'UPDATE failure_codes SET label = ?, active = ? WHERE id = ? AND user_id = ?'
    ).run(
      input.label ?? String(row.label),
      input.active === undefined ? Number(row.active) : input.active ? 1 : 0,
      id,
      userId
    );
    audit(db, userId, 'failure_code.updated', id, {}, now);
    return failureCatalog(db, userId).items.find((item) => item.id === id)!;
  });
}

const DAY = 86400000;
/** Failures counted in one report at most; older ones are left out and flagged. */
export const PARETO_ORDER_LIMIT = 20000;
export const PARETO_ROWS = 25;

export type ParetoRow = {
  key: string | null;
  label: string;
  failures: number;
  downtimeMinutes: number;
  cost: number;
  share: number;
  cumulativeShare: number;
};

const round = (value: number, places = 2) =>
  Math.round(value * 10 ** places) / 10 ** places;

/**
 * Which failure modes, causes, remedies or assets account for most failures, ranked by
 * count with downtime and maintenance cost alongside. A failure is a corrective or coded
 * work order completed in the window (default the last 90 days, at most 366).
 */
export function failurePareto(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof paretoFiltersSchema>,
  now = Date.now()
) {
  const until = filters.until ? Date.parse(filters.until) : now;
  const since = filters.since ? Date.parse(filters.since) : until - 90 * DAY;
  if (since >= until || until - since > 366 * DAY || until > now + 300000)
    throw new ApiError(
      400,
      'INVALID_DATE_RANGE',
      'Choose an ordered time range of up to 366 days, ending no more than five minutes in the future.'
    );
  if (filters.assetId) getAsset(db, userId, filters.assetId);
  const args: SQLInputValue[] = [
    userId,
    new Date(since).toISOString(),
    new Date(until).toISOString(),
  ];
  if (filters.assetId) args.push(filters.assetId);
  if (filters.riskClass) args.push(userId, filters.riskClass);
  const rows = db
    .prepare(
      `SELECT w.id, w.asset_id, w.problem_code, w.cause_code, w.remedy_code, coalesce(w.downtime_minutes, 0) AS downtime,
         (SELECT coalesce(sum(-t.quantity * t.unit_cost), 0) FROM part_transactions t WHERE t.work_order_id = w.id AND t.user_id = w.user_id AND t.kind IN ('issue','return'))
         + (SELECT coalesce(sum(l.hours * l.hourly_rate), 0) FROM labor_entries l WHERE l.work_order_id = w.id AND l.user_id = w.user_id) AS cost
       FROM work_orders w
       WHERE w.user_id = ? AND w.status = 'completed' AND w.completed_at >= ? AND w.completed_at <= ?
         AND (w.maintenance_type = 'corrective' OR w.problem_code IS NOT NULL)${filters.assetId ? ' AND w.asset_id = ?' : ''}${filters.riskClass ? ' AND w.asset_id IN (SELECT asset_id FROM asset_criticality WHERE user_id = ? AND risk_class = ?)' : ''}
       ORDER BY w.completed_at DESC LIMIT ?`
    )
    .all(...args, PARETO_ORDER_LIMIT + 1);
  const truncatedOrders = rows.length > PARETO_ORDER_LIMIT;
  const counted = rows.slice(0, PARETO_ORDER_LIMIT);
  const column = filters.by === 'asset' ? 'asset_id' : `${filters.by}_code`;
  const groups = new Map<
    string | null,
    { failures: number; downtime: number; cost: number }
  >();
  for (const row of counted) {
    const key = row[column] === null ? null : String(row[column]);
    const group = groups.get(key) ?? { failures: 0, downtime: 0, cost: 0 };
    group.failures += 1;
    group.downtime += Number(row.downtime);
    group.cost += Number(row.cost);
    groups.set(key, group);
  }
  const assetNames =
    filters.by === 'asset'
      ? new Map(
          db
            .prepare('SELECT id, name FROM assets WHERE user_id = ?')
            .all(userId)
            .map((row) => [String(row.id), String(row.name)])
        )
      : null;
  const describe = (key: string | null) => {
    if (key === null) return filters.by === 'asset' ? 'No asset' : 'Not coded';
    if (assetNames) return assetNames.get(key) ?? 'Unknown asset';
    return labelFor(db, userId, filters.by as FailureKind, key)?.label ?? key;
  };
  const total = counted.length;
  let running = 0;
  const ranked = [...groups]
    .sort(
      ([keyA, a], [keyB, b]) =>
        b.failures - a.failures ||
        b.downtime - a.downtime ||
        String(keyA).localeCompare(String(keyB))
    )
    .map(([key, value]): ParetoRow => {
      running += value.failures;
      return {
        key,
        label: describe(key),
        failures: value.failures,
        downtimeMinutes: round(value.downtime, 1),
        cost: round(value.cost),
        share: total ? round((value.failures / total) * 100, 1) : 0,
        cumulativeShare: total ? round((running / total) * 100, 1) : 0,
      };
    });
  const coded = counted.filter((row) => row.problem_code !== null).length;
  return {
    by: filters.by,
    window: {
      since: new Date(since).toISOString(),
      until: new Date(until).toISOString(),
    },
    totals: {
      failures: total,
      downtimeMinutes: round(
        counted.reduce((sum, row) => sum + Number(row.downtime), 0),
        1
      ),
      cost: round(counted.reduce((sum, row) => sum + Number(row.cost), 0)),
      /** Share of failures with a problem code: low values make the ranking unreliable. */
      codedPercent: total ? round((coded / total) * 100, 1) : 0,
    },
    /** The groups that together account for 80% of failures. */
    vitalFew: ranked.filter(
      (row, index) => index === 0 || ranked[index - 1].cumulativeShare < 80
    ).length,
    rows: ranked.slice(0, PARETO_ROWS),
    truncated: truncatedOrders || ranked.length > PARETO_ROWS,
  };
}
