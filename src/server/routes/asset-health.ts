import type { IntegrationScope } from '@/lib/integration-contracts';
import * as contract from '../contracts';
import { ApiError } from '../errors';
import { json } from '../http';
import {
  ASSET_HEALTH_RATE,
  assetHealth,
  fleetHealth,
} from '../operations/asset-health';
import { consumeLimits } from '../rate-limit';
import type { AuthenticatedContext, Route } from '../routing';
import { search } from '../routing';

/**
 * The index summarizes alerts, telemetry and work orders, so beyond the route's
 * assets:read a token needs the read scopes of all three: otherwise it would learn from
 * the score and its drivers about records its scopes do not cover. Every workspace role
 * holds all of them.
 */
const HEALTH_SCOPES: IntegrationScope[] = [
  'alerts:read',
  'telemetry:read',
  'work-orders:read',
];
const list = new Intl.ListFormat('en', { type: 'conjunction' });

function requireHealthScopes(context: AuthenticatedContext) {
  const missing = HEALTH_SCOPES.filter(
    (scope) =>
      context.access && !context.access.credential.scopes.includes(scope)
  );
  if (missing.length)
    throw new ApiError(
      403,
      'INSUFFICIENT_SCOPE',
      `The health index also needs the ${list.format(missing)} scope${missing.length > 1 ? 's' : ''}.`
    );
}

/** Each session member and each token has its own budget, as for the audit stream. */
function budgetHealth(context: AuthenticatedContext) {
  consumeLimits(
    context.db,
    context.access?.credential.id ?? context.actor.id,
    [{ scope: 'asset-health', ...ASSET_HEALTH_RATE }],
    context.now
  );
}

export const assetHealthRoutes: Route[] = [
  {
    pattern: 'assets/health',
    operations: {
      GET: {
        // Asset-bound tokens never reach the fleet: they only reach their own asset's paths.
        access: 'assets:read',
        handle: (context) => {
          requireHealthScopes(context);
          const filters = search(context, contract.assetHealthFiltersSchema);
          budgetHealth(context);
          return json(
            fleetHealth(context.db, context.user.id, filters, context.now),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'assets/:id/health',
    operations: {
      GET: {
        access: 'assets:read',
        handle: (context) => {
          requireHealthScopes(context);
          const id = contract.idSchema.parse(context.params.id);
          budgetHealth(context);
          return json(
            assetHealth(context.db, context.user.id, id, context.now),
            context.requestId
          );
        },
      },
    },
  },
];
