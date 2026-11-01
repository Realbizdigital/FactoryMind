import type { DatabaseSync } from 'node:sqlite';
import * as contract from './contracts';
import * as operations from './operations';
import { listReports } from './reports';
import { PERSONAL_AUDIT_EVENTS, roleAllows, type ActingRole } from './teams';

/**
 * Everything the server workspace page shows, in one request. Each list keeps the limits
 * of its own endpoint (newest 100, audit 20), so one page load or refresh costs a single
 * request against the account budget instead of one per list.
 */
export function workspaceSnapshot(
  db: DatabaseSync,
  userId: string,
  now = Date.now(),
  role: ActingRole = 'owner'
) {
  const page = { limit: 100 };
  return {
    workspace: {
      ownerId: userId,
      ownerName: String(
        db.prepare('SELECT name FROM users WHERE id = ?').get(userId)?.name ??
          ''
      ),
      role,
    },
    summary: operations.dashboardSummary(db, userId, now),
    assets: operations.listAssets(db, userId, 100, 0),
    workOrders: operations.listOrders(
      db,
      userId,
      contract.orderFiltersSchema.parse(page)
    ),
    reports: listReports(db, userId, contract.reportFiltersSchema.parse(page)),
    // Members whose role cannot read the audit log get an empty page.
    audit: roleAllows(role, 'audit:read')
      ? operations.listAudit(
          db,
          userId,
          20,
          0,
          role === 'owner' ? [] : PERSONAL_AUDIT_EVENTS
        )
      : { items: [], total: 0, limit: 20, offset: 0 },
    alertRules: operations.listAlertRules(
      db,
      userId,
      contract.alertRuleFiltersSchema.parse(page)
    ),
    alerts: operations.listAlerts(
      db,
      userId,
      contract.alertFiltersSchema.parse({ ...page, status: 'active' })
    ),
    maintenanceSchedules: operations.listSchedules(
      db,
      userId,
      contract.scheduleFiltersSchema.parse(page)
    ),
    failureCodes: operations.failureCatalog(db, userId),
    meterPlans: operations.listMeterPlans(
      db,
      userId,
      contract.meterPlanFiltersSchema.parse(page)
    ),
    parts: operations.listParts(
      db,
      userId,
      contract.partFiltersSchema.parse(page)
    ),
    purchaseOrders: operations.listPurchaseOrders(
      db,
      userId,
      contract.purchaseOrderFiltersSchema.parse(page)
    ),
    // The triage queue: open requests, most urgent and then oldest first.
    workRequests: operations.listWorkRequests(
      db,
      userId,
      contract.workRequestFiltersSchema.parse({
        ...page,
        status: 'open',
        sort: 'triage',
      })
    ),
  };
}
export type WorkspaceSnapshot = ReturnType<typeof workspaceSnapshot>;
