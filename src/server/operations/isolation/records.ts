import type { DatabaseSync } from 'node:sqlite';
import type { RiskClass } from '@/lib/criticality';
import type { energyTypes } from '../../contracts';
import { currentActor } from '../../audit';

export type EnergyType = (typeof energyTypes)[number];
export type IsolationPoint = {
  position: number;
  energyType: EnergyType;
  location: string;
  method: string;
  verification: string;
};
export type IsolationProcedure = {
  assetId: string;
  points: IsolationPoint[];
  /** 0 until a procedure is first saved for the asset. */
  version: number;
  updatedAt: string | null;
};
export type IsolationStepName = 'applied' | 'verified' | 'removed';
export type IsolationStep = {
  /** The person named as having done it. */
  by: string;
  at: string;
  /** The account that recorded it. */
  recordedBy: string;
};
export type PermitIsolation = IsolationPoint &
  Record<IsolationStepName, IsolationStep | null>;
export type PermitStatus = 'issued' | 'closed' | 'cancelled';
export type Permit = {
  id: string;
  /** Allocated per account in issue order, for example PTW-000042. */
  number: string;
  workOrderId: string;
  workOrderTitle: string;
  assetId: string;
  assetName: string;
  /**
   * The asset's criticality class when the permit was issued, kept as part of the record
   * like the points it copied; null for an asset not assessed then.
   */
  riskClass: RiskClass | null;
  /** The version of the asset's procedure the permit copied. */
  procedureVersion: number;
  /** `issued` while in force; `cancelled` when its work order was cancelled. */
  status: PermitStatus;
  note: string;
  issuedAt: string;
  issuedByName: string;
  closedAt: string | null;
  closedByName: string | null;
  isolations: PermitIsolation[];
  /** In force with every point applied and verified and none removed: work may start. */
  isolated: boolean;
  /** No point is applied without having been removed: the permit may close. */
  restored: boolean;
  version: number;
  updatedAt: string;
};

export const permitNumber = (value: number) =>
  'PTW-' + String(value).padStart(6, '0');

/** Who records a step: the member acting in the workspace, or its owner. */
export const recorder = (userId: string) => currentActor() ?? userId;

/** The permit in force on an asset, if any, by number. */
export function issuedOnAsset(
  db: DatabaseSync,
  userId: string,
  assetId: string
) {
  const row = db
    .prepare(
      "SELECT number FROM permits WHERE user_id = ? AND asset_id = ? AND status = 'issued' ORDER BY number LIMIT 1"
    )
    .get(userId, assetId);
  return row ? permitNumber(Number(row.number)) : null;
}

/** Counts over the isolation records of a permit `m`, built from fixed SQL only. */
const count = (condition: string) =>
  `(SELECT count(*) FROM permit_isolations i WHERE i.permit_id = m.id AND i.user_id = m.user_id${condition})`;
export const POINTS = count('');
export const PENDING = count(
  ' AND (i.verified_at IS NULL OR i.removed_at IS NOT NULL)'
);
export const APPLIED = count(
  ' AND i.applied_at IS NOT NULL AND i.removed_at IS NULL'
);
/** Whether a permit row with those counts isolates its asset, and whether it is restored. */
export const progress = (row: Record<string, unknown>) => ({
  isolated:
    row.status === 'issued' &&
    Number(row.points) > 0 &&
    Number(row.pending) === 0,
  restored: Number(row.applied) === 0,
});

export const SELECT_PERMIT = `SELECT m.*, ${POINTS} AS points, ${PENDING} AS pending, ${APPLIED} AS applied, w.title AS work_order_title, a.name AS asset_name, issuer.name AS issued_by_name, closer.name AS closed_by_name FROM permits m JOIN work_orders w ON w.id = m.work_order_id AND w.user_id = m.user_id JOIN assets a ON a.id = m.asset_id AND a.user_id = m.user_id JOIN users issuer ON issuer.id = m.issued_by LEFT JOIN users closer ON closer.id = m.closed_by`;
const SELECT_ISOLATIONS =
  'SELECT i.*, ua.name AS applied_recorder_name, uv.name AS verified_recorder_name, ur.name AS removed_recorder_name FROM permit_isolations i LEFT JOIN users ua ON ua.id = i.applied_recorder LEFT JOIN users uv ON uv.id = i.verified_recorder LEFT JOIN users ur ON ur.id = i.removed_recorder WHERE i.user_id = ? AND i.permit_id = ? ORDER BY i.position';
/** Fixed column names per step, so no request text ever reaches the SQL. */
export const STEP_COLUMNS = {
  applied: { by: 'applied_by', at: 'applied_at', recorder: 'applied_recorder' },
  verified: {
    by: 'verified_by',
    at: 'verified_at',
    recorder: 'verified_recorder',
  },
  removed: { by: 'removed_by', at: 'removed_at', recorder: 'removed_recorder' },
} as const;

function step(
  row: Record<string, unknown>,
  name: IsolationStepName
): IsolationStep | null {
  const columns = STEP_COLUMNS[name];
  if (row[columns.at] === null) return null;
  return {
    by: String(row[columns.by]),
    at: String(row[columns.at]),
    recordedBy: String(row[name + '_recorder_name']),
  };
}

/** One isolation record, from a row with the recorders' names joined. */
export function permitIsolation(row: Record<string, unknown>): PermitIsolation {
  return {
    position: Number(row.position),
    energyType: String(row.energy_type) as EnergyType,
    location: String(row.location),
    method: String(row.method),
    verification: String(row.verification),
    applied: step(row, 'applied'),
    verified: step(row, 'verified'),
    removed: step(row, 'removed'),
  };
}

export type PermitRecord = Omit<Permit, 'isolations'>;
export function permitRecord(row: Record<string, unknown>): PermitRecord {
  return {
    id: String(row.id),
    number: permitNumber(Number(row.number)),
    workOrderId: String(row.work_order_id),
    workOrderTitle: String(row.work_order_title),
    assetId: String(row.asset_id),
    assetName: String(row.asset_name),
    riskClass:
      row.risk_class == null ? null : (String(row.risk_class) as RiskClass),
    procedureVersion: Number(row.procedure_version),
    status: String(row.status) as PermitStatus,
    note: String(row.note),
    issuedAt: String(row.created_at),
    issuedByName: String(row.issued_by_name),
    closedAt: row.closed_at === null ? null : String(row.closed_at),
    closedByName:
      row.closed_by_name == null ? null : String(row.closed_by_name),
    ...progress(row),
    version: Number(row.version),
    updatedAt: String(row.updated_at),
  };
}

export function permit(db: DatabaseSync, row: Record<string, unknown>): Permit {
  return {
    ...permitRecord(row),
    isolations: db
      .prepare(SELECT_ISOLATIONS)
      .all(String(row.user_id), String(row.id))
      .map(permitIsolation),
  };
}
