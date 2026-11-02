import assert from 'node:assert/strict';
import { rm, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { directory, external, start, stop } from './smoke/harness.mjs';
import { checkAccount } from './smoke/account.mjs';
import { checkTelemetry } from './smoke/telemetry.mjs';
import { checkAccountExport } from './smoke/account-export.mjs';
import { checkProduction } from './smoke/production.mjs';
import { checkMaintenanceCosts } from './smoke/maintenance-costs.mjs';
import { checkPurchasing } from './smoke/purchasing.mjs';
import { checkImports } from './smoke/imports.mjs';
import { checkStockOptimisation } from './smoke/stock-optimisation.mjs';
import { checkWebhooks } from './smoke/webhooks.mjs';
import { checkReliability } from './smoke/reliability.mjs';
import { checkAudit } from './smoke/audit.mjs';
import { checkRecords } from './smoke/records.mjs';
import { checkPersistence } from './smoke/persistence.mjs';
import { checkTeam } from './smoke/team.mjs';
import { checkWorkRequests } from './smoke/work-requests.mjs';
import { checkPlanning } from './smoke/planning.mjs';
import { checkServiceLevels } from './smoke/sla.mjs';
import { checkPermits } from './smoke/permits.mjs';
import { checkCriticality } from './smoke/criticality.mjs';
import { checkMemberAudit } from './smoke/member-audit.mjs';
import { checkTwoFactor } from './smoke/two-factor.mjs';

// Each area checks the production server in turn and hands later areas what they build on.
try {
  if (!external) await start();
  const { password, signedIn, id } = await checkAccount();
  const { issued, bearer, batch } = await checkTelemetry({ password, id });
  await checkAccountExport();
  const { production } = await checkProduction({ id, bearer });
  const { job, kpi } = await checkMaintenanceCosts({ id, production });
  await checkPurchasing();
  await checkImports();
  await checkStockOptimisation();
  await checkWebhooks({ password, job });
  await checkReliability({ id, bearer });
  await checkAudit({ password });
  await checkRecords({ id });
  await checkPersistence({ id, issued, bearer, batch });
  const { ownerCookie, memberCookie } = await checkTeam({ password, signedIn });
  const { linked } = await checkWorkRequests({ id, ownerCookie, memberCookie });
  await checkPlanning({ linked });
  await checkServiceLevels({ kpi });
  const { smokePress, permit } = await checkPermits();
  await checkCriticality({ smokePress });
  await checkMemberAudit({ ownerCookie, linked, smokePress, permit });
  await checkTwoFactor({ password });
  console.log(
    'Production smoke passed: security headers, login, Origin checks, scoped tokens, replay protection, summaries, alerts, anomaly screening, OEE, energy performance, inventory, purchase orders and receiving, spreadsheet imports, stock optimisation, maintenance cost, maintenance scorecard, checklists, asset hierarchy, usage-based maintenance, failure Pareto, Weibull life analysis, reliability growth, asset health index, audit chain, audit stream and collector, webhooks, team roles and attribution, security posture, work requests and triage, crafts, technicians and work assignment, capacity planning and schedule levelling, service-level targets and compliance, lockout/tagout permits to work, asset criticality and the risk matrix, conditional requests, two-factor sign-in, encrypted secrets, session list, account export, metrics access, reports, work orders' +
      (external ? '.' : ', backup, integrity and restored persistence.')
  );
} finally {
  await stop();
  if (directory) {
    const target = path.resolve(directory);
    const parent = path.resolve(tmpdir());
    assert.equal(path.dirname(target), parent);
    assert.ok(path.basename(target).startsWith('factorymind-smoke-'));
    assert.equal((await lstat(target)).isSymbolicLink(), false);
    await rm(target, { recursive: true });
  }
}
