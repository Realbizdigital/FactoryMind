import { compileRoutes, matchRoute } from '../routing';
import { accountRoutes } from './account';
import { alertRoutes } from './alerts';
import { assetHealthRoutes } from './asset-health';
import { authRoutes } from './auth';
import { checklistRoutes } from './checklists';
import { costRoutes } from './costs';
import { energyRoutes } from './energy';
import { importRoutes } from './imports';
import { inventoryRoutes } from './inventory';
import { operationRoutes } from './operations';
import { productionRoutes } from './production';
import { reportRoutes } from './reports';
import { scheduleRoutes } from './schedules';
import { webhookRoutes } from './webhooks';
import { workRequestRoutes } from './work-requests';
import { technicianRoutes } from './technicians';
import { planningRoutes } from './planning';
import { slaRoutes } from './sla';
import { permitRoutes } from './permits';
import { criticalityRoutes } from './criticality';
import { teamRoutes } from './teams';

/** Every /api/v1 operation. Token scopes, method checks and log templates derive from this table. */
export const apiRoutes = compileRoutes([
  ...authRoutes,
  ...accountRoutes,
  ...reportRoutes,
  ...operationRoutes,
  ...assetHealthRoutes,
  ...workRequestRoutes,
  ...technicianRoutes,
  ...planningRoutes,
  ...slaRoutes,
  ...permitRoutes,
  ...criticalityRoutes,
  ...alertRoutes,
  ...scheduleRoutes,
  ...productionRoutes,
  ...energyRoutes,
  ...inventoryRoutes,
  ...importRoutes,
  ...costRoutes,
  ...checklistRoutes,
  ...webhookRoutes,
  ...teamRoutes,
]);

/** Normalize a v1 path to its route template, without leaking identifiers or unknown segments. */
export function routeTemplate(pathname: string) {
  const path = pathname.replace(/\/$/, '');
  if (!path.startsWith('/api/v1/')) return null;
  const match = matchRoute(apiRoutes, path.slice('/api/v1/'.length));
  return match ? '/api/v1/' + match.route.pattern : null;
}
