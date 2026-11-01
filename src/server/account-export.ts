import type { DatabaseSync } from 'node:sqlite';
import type { User } from './auth';
import { audit } from './audit';
import { getTeam } from './teams';
import { migrations, transaction } from './database';
import { listTokens } from './integration-tokens';
import {
  allPermits,
  allPurchaseOrders,
  allTechnicians,
  allWorkRequests,
  checklistRow,
  getAlert,
  getAlertRule,
  getAsset,
  getIsolationProcedure,
  getMeterPlan,
  getOrder,
  getPart,
  getProductionRun,
  getSchedule,
  laborRow,
  listCrafts,
  listSlaTargets,
  listWebhooks,
  permitIsolation,
} from './operations';
import { consumeLimits } from './rate-limit';
import { getReport } from './reports';

export const EXPORT_TELEMETRY_LIMIT = 20000;
export const EXPORT_AUDIT_LIMIT = 5000;
export const EXPORT_HISTORY_LIMIT = 20000;

const ids = (db: DatabaseSync, sql: string, ...values: (string | number)[]) =>
  db
    .prepare(sql)
    .all(...values)
    .map((row) => String(row.id));

/**
 * A portable JSON copy of everything the account owns, for backup or migration by the
 * account holder. Credentials appear only as token metadata; password and token hashes,
 * session tokens and other accounts' records are never included. Telemetry and audit
 * history are bounded to the newest records and flagged when truncated. The rate limit
 * is consumed first, in its own transaction, so a failed export still counts.
 */
export function exportAccount(db: DatabaseSync, user: User, now = Date.now()) {
  consumeLimits(
    db,
    user.id,
    [{ scope: 'account-export', maximum: 5, windowMs: 3600000 }],
    now
  );
  // One transaction gives a consistent snapshot of every table in the export.
  return transaction(db, () => {
    const owned = (table: string, order = 'created_at, id') =>
      ids(
        db,
        `SELECT id FROM ${table} WHERE user_id = ? ORDER BY ${order}`,
        user.id
      );
    const bounded = <T>(
      sql: string,
      map: (row: Record<string, unknown>) => T
    ) => {
      const rows = db.prepare(sql).all(user.id, EXPORT_HISTORY_LIMIT + 1);
      return {
        truncated: rows.length > EXPORT_HISTORY_LIMIT,
        items: rows.slice(0, EXPORT_HISTORY_LIMIT).map(map),
      };
    };
    const telemetryRows = db
      .prepare(
        'SELECT id, asset_id, recorded_at, received_at, readings_json FROM telemetry WHERE user_id = ? ORDER BY recorded_at DESC, id DESC LIMIT ?'
      )
      .all(user.id, EXPORT_TELEMETRY_LIMIT + 1);
    const auditRows = db
      .prepare(
        'SELECT id, event, resource_id, metadata_json, created_at, actor_id, seq, hash FROM audit_events WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?'
      )
      .all(user.id, EXPORT_AUDIT_LIMIT + 1);
    const document = {
      format: 'factorymind.account-export',
      formatVersion: 1,
      schemaVersion: migrations.at(-1)!.version,
      exportedAt: new Date(now).toISOString(),
      account: user,
      assets: owned('assets').map((id) => getAsset(db, user.id, id)),
      workOrders: owned('work_orders').map((id) =>
        getOrder(db, user.id, id, now)
      ),
      maintenanceSchedules: owned('maintenance_schedules').map((id) =>
        getSchedule(db, user.id, id)
      ),
      meterPlans: owned('meter_plans').map((id) =>
        getMeterPlan(db, user.id, id)
      ),
      alertRules: owned('alert_rules').map((id) =>
        getAlertRule(db, user.id, id)
      ),
      alerts: owned('alerts').map((id) => getAlert(db, user.id, id)),
      reports: owned('reports').map((id) => getReport(db, user.id, id)),
      productionRuns: owned('production_runs', 'started_at, id').map((id) =>
        getProductionRun(db, user.id, id)
      ),
      parts: owned('parts', 'sku, id').map((id) => getPart(db, user.id, id)),
      partTransactions: bounded(
        'SELECT * FROM part_transactions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
        (row) => ({
          id: String(row.id),
          partId: String(row.part_id),
          workOrderId:
            row.work_order_id === null ? null : String(row.work_order_id),
          kind: String(row.kind),
          quantity: Number(row.quantity),
          unitCost: Number(row.unit_cost),
          balanceAfter: Number(row.balance_after),
          note: String(row.note),
          createdAt: String(row.created_at),
        })
      ),
      purchaseOrders: allPurchaseOrders(db, user.id),
      workRequests: allWorkRequests(db, user.id),
      crafts: listCrafts(db, user.id).items,
      technicians: allTechnicians(db, user.id),
      // One entry per priority; work orders carry their own clocks.
      slaTargets: listSlaTargets(db, user.id).items,
      // Every saved procedure, emptied ones included; bounded by the asset limit.
      isolationProcedures: ids(
        db,
        'SELECT asset_id AS id FROM isolation_procedures WHERE user_id = ? ORDER BY created_at, asset_id',
        user.id
      ).map((id) => getIsolationProcedure(db, user.id, id)),
      // Every permit; their isolation records, up to 30 each, are bounded separately.
      permits: allPermits(db, user.id),
      permitIsolations: bounded(
        'SELECT i.*, ua.name AS applied_recorder_name, uv.name AS verified_recorder_name, ur.name AS removed_recorder_name FROM permits m CROSS JOIN permit_isolations i ON i.user_id = m.user_id AND i.permit_id = m.id LEFT JOIN users ua ON ua.id = i.applied_recorder LEFT JOIN users uv ON uv.id = i.verified_recorder LEFT JOIN users ur ON ur.id = i.removed_recorder WHERE m.user_id = ? ORDER BY m.number DESC, i.position LIMIT ?',
        (row) => ({ permitId: String(row.permit_id), ...permitIsolation(row) })
      ),
      // CROSS JOIN keeps orders outermost, so lines come in index order and the LIMIT
      // stops the walk instead of sorting every line of the account.
      purchaseOrderLines: bounded(
        'SELECT l.* FROM purchase_orders o CROSS JOIN purchase_order_lines l ON l.user_id = o.user_id AND l.purchase_order_id = o.id WHERE o.user_id = ? ORDER BY o.number DESC, l.position LIMIT ?',
        (row) => ({
          id: String(row.id),
          purchaseOrderId: String(row.purchase_order_id),
          partId: String(row.part_id),
          position: Number(row.position),
          quantity: Number(row.quantity),
          unitCost: Number(row.unit_cost),
          receivedQuantity: Number(row.received_quantity),
        })
      ),
      laborEntries: bounded(
        'SELECT * FROM labor_entries WHERE user_id = ? ORDER BY performed_at DESC, id DESC LIMIT ?',
        laborRow
      ),
      checklistItems: bounded(
        'SELECT * FROM work_order_checklist WHERE user_id = ? ORDER BY work_order_id, position LIMIT ?',
        (row) => ({
          workOrderId: String(row.work_order_id),
          ...checklistRow(row),
        })
      ),
      apiTokens: listTokens(db, user.id),
      // Signing secrets are never exported.
      webhooks: listWebhooks(db, user.id).items,
      telemetry: {
        truncated: telemetryRows.length > EXPORT_TELEMETRY_LIMIT,
        items: telemetryRows.slice(0, EXPORT_TELEMETRY_LIMIT).map((row) => ({
          id: String(row.id),
          assetId: String(row.asset_id),
          recordedAt: String(row.recorded_at),
          receivedAt: String(row.received_at),
          readings: JSON.parse(String(row.readings_json)),
        })),
      },
      audit: {
        truncated: auditRows.length > EXPORT_AUDIT_LIMIT,
        items: auditRows.slice(0, EXPORT_AUDIT_LIMIT).map((row) => ({
          id: String(row.id),
          event: String(row.event),
          resourceId: row.resource_id === null ? null : String(row.resource_id),
          metadata: JSON.parse(String(row.metadata_json)),
          createdAt: String(row.created_at),
          actorId: row.actor_id === null ? null : String(row.actor_id),
          // Chain position and hash, to check against /audit/verify or a kept head.
          seq: row.seq === null ? null : Number(row.seq),
          hash: row.hash === null ? null : String(row.hash),
        })),
      },
      team: getTeam(db, user.id, now),
    };
    audit(db, user.id, 'account.exported', null, {}, now);
    return document;
  });
}
