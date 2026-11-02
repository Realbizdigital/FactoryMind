import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import {
  classMinimumRisk,
  classPriority,
  riskClasses,
  riskClassOf,
  type RiskClass,
} from '@/lib/criticality';
import type { criticalityAssessmentSchema } from '../contracts';
import { audit, currentActor } from '../audit';
import { transaction } from '../database';
import { versionConflict } from '../errors';
import { getAsset } from './assets';

/**
 * Asset criticality assessments. Each asset holds at most one, replaced by every
 * reassessment, so storage is bounded by the asset limit; earlier scores stay in the audit
 * log. The database derives risk and class from the scores (migration 24).
 */
export function assessCriticality(
  db: DatabaseSync,
  userId: string,
  assetId: string,
  input: z.infer<typeof criticalityAssessmentSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const previous = getAsset(db, userId, assetId).criticality;
    const stored = previous?.version ?? 0;
    if (stored !== input.version)
      throw versionConflict(
        stored,
        "This asset's criticality changed. Reload before assessing it."
      );
    const stamp = new Date(now).toISOString();
    const assessor = currentActor() ?? userId;
    const { safety, environment, production, cost, likelihood, note } = input;
    if (previous)
      db.prepare(
        'UPDATE asset_criticality SET safety = ?, environment = ?, production = ?, cost = ?, likelihood = ?, note = ?, assessed_by = ?, assessed_at = ?, version = version + 1 WHERE asset_id = ? AND user_id = ?'
      ).run(
        safety,
        environment,
        production,
        cost,
        likelihood,
        note,
        assessor,
        stamp,
        assetId,
        userId
      );
    else
      db.prepare(
        'INSERT INTO asset_criticality (asset_id, user_id, safety, environment, production, cost, likelihood, note, assessed_by, assessed_at, version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)'
      ).run(
        assetId,
        userId,
        safety,
        environment,
        production,
        cost,
        likelihood,
        note,
        assessor,
        stamp,
        stamp
      );
    const assessed = getAsset(db, userId, assetId).criticality!;
    // The note is free text, so the log keeps the scores and what they made of the asset.
    audit(
      db,
      userId,
      'asset_criticality.assessed',
      assetId,
      {
        safety,
        environment,
        production,
        cost,
        likelihood,
        riskScore: assessed.riskScore,
        riskClass: assessed.riskClass,
        previousRiskClass: previous?.riskClass ?? null,
        version: assessed.version,
      },
      now
    );
    return assessed;
  });
}

/** Assets listed per class in the report, highest risk first. */
export const CRITICALITY_REPORT_ASSET_LIMIT = 100;
export type CriticalityReportAsset = {
  assetId: string;
  name: string;
  equipmentType: string;
  status: string;
  /** Null for an asset not yet assessed. */
  consequence: number | null;
  likelihood: number | null;
  riskScore: number | null;
  assessedAt: string | null;
};
type AssetGroup = {
  assets: number;
  items: CriticalityReportAsset[];
  truncated: boolean;
};
export type CriticalityReport = {
  /** Every cell of the 5×5 risk matrix, the most likely row first, as it is drawn. */
  matrix: {
    likelihood: number;
    consequence: number;
    riskScore: number;
    riskClass: RiskClass;
    assets: number;
  }[];
  classes: (AssetGroup & {
    riskClass: RiskClass;
    minimumRisk: number;
    defaultPriority: (typeof classPriority)[RiskClass];
  })[];
  unassessed: AssetGroup;
};

const SCALE = [1, 2, 3, 4, 5];

function group(items: CriticalityReportAsset[]): AssetGroup {
  return {
    assets: items.length,
    items: items.slice(0, CRITICALITY_REPORT_ASSET_LIMIT),
    truncated: items.length > CRITICALITY_REPORT_ASSET_LIMIT,
  };
}

/**
 * The workspace's risk profile: how many assets sit in each cell of the risk matrix, and
 * the assets of each class. Retired assets need no maintenance and are left out. The walk
 * is bounded by the account's asset limit.
 */
export function criticalityReport(
  db: DatabaseSync,
  userId: string
): CriticalityReport {
  const rows = db
    .prepare(
      "SELECT a.id, a.name, a.equipment_type, a.status, max(c.safety, c.environment, c.production, c.cost) AS consequence, c.likelihood, c.risk_score, c.risk_class, c.assessed_at FROM assets a LEFT JOIN asset_criticality c ON c.asset_id = a.id AND c.user_id = a.user_id WHERE a.user_id = ? AND a.status <> 'retired' ORDER BY c.risk_score DESC, a.name COLLATE NOCASE, a.id"
    )
    .all(userId);
  const cells = new Map<string, number>();
  const byClass = new Map<RiskClass | null, CriticalityReportAsset[]>();
  for (const row of rows) {
    const assessed = row.risk_class !== null;
    const item: CriticalityReportAsset = {
      assetId: String(row.id),
      name: String(row.name),
      equipmentType: String(row.equipment_type),
      status: String(row.status),
      consequence: assessed ? Number(row.consequence) : null,
      likelihood: assessed ? Number(row.likelihood) : null,
      riskScore: assessed ? Number(row.risk_score) : null,
      assessedAt: assessed ? String(row.assessed_at) : null,
    };
    const riskClass = assessed ? (String(row.risk_class) as RiskClass) : null;
    if (!byClass.has(riskClass)) byClass.set(riskClass, []);
    byClass.get(riskClass)!.push(item);
    if (assessed) {
      const cell = `${item.likelihood}:${item.consequence}`;
      cells.set(cell, (cells.get(cell) ?? 0) + 1);
    }
  }
  return {
    matrix: [...SCALE].reverse().flatMap((likelihood) =>
      SCALE.map((consequence) => ({
        likelihood,
        consequence,
        riskScore: likelihood * consequence,
        riskClass: riskClassOf(likelihood * consequence),
        assets: cells.get(`${likelihood}:${consequence}`) ?? 0,
      }))
    ),
    classes: riskClasses.map((riskClass) => ({
      riskClass,
      minimumRisk: classMinimumRisk[riskClass],
      defaultPriority: classPriority[riskClass],
      ...group(byClass.get(riskClass) ?? []),
    })),
    unassessed: group(byClass.get(null) ?? []),
  };
}
