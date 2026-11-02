import * as contract from '../contracts';
import { ApiError } from '../errors';
import { json } from '../http';
import { energyPerformance } from '../operations/energy-performance';
import {
  callerOf,
  search,
  type AuthenticatedContext,
  type Route,
} from '../routing';
import { roleAllows } from '../teams';

/**
 * Energy performance reveals daily production as well as energy, so a caller needs
 * production:read on top of the route's telemetry:read: a token, or a member whose role,
 * that may read telemetry but not production runs learns no output counts.
 */
function requireProductionRead(context: AuthenticatedContext) {
  if (context.access) {
    if (!context.access.credential.scopes.includes('production:read'))
      throw new ApiError(
        403,
        'INSUFFICIENT_SCOPE',
        'Energy performance also reads production runs: the token needs production:read as well as telemetry:read.'
      );
  } else if (!roleAllows(context.role, 'production:read'))
    throw new ApiError(
      403,
      'ROLE_FORBIDDEN',
      'Your role in this workspace does not allow this action.'
    );
}

export const energyRoutes: Route[] = [
  {
    pattern: 'energy/performance',
    operations: {
      GET: {
        access: 'telemetry:read',
        handle: (context) => {
          requireProductionRead(context);
          return json(
            energyPerformance(
              context.db,
              context.user.id,
              callerOf(context),
              search(context, contract.energyFiltersSchema),
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
];
