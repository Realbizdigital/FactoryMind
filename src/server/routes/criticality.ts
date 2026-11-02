import * as contract from '../contracts';
import { json } from '../http';
import {
  assessCriticality,
  criticalityReport,
} from '../operations/criticality';
import { body, type Route } from '../routing';

/**
 * Asset criticality is part of the asset record: read with assets:read and assessed by
 * planners and above under assets:write, like the isolation procedure. The report covers
 * every asset of the workspace, which asset-bound tokens cannot reach.
 */
export const criticalityRoutes: Route[] = [
  {
    pattern: 'assets/:id/criticality',
    versioned: 'from-zero',
    operations: {
      PATCH: {
        access: 'assets:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            assessCriticality(
              context.db,
              context.user.id,
              id,
              await body(context, contract.criticalityAssessmentSchema, 4000),
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'reports/criticality',
    operations: {
      GET: {
        access: 'assets:read',
        handle: ({ db, user, requestId }) =>
          json(criticalityReport(db, user.id), requestId),
      },
    },
  },
];
