import * as contract from '../contracts';
import { json } from '../http';
import {
  detectSlaBreaches,
  listSlaTargets,
  patchSlaTarget,
} from '../operations/sla';
import { slaReport } from '../operations/sla-report';
import { body, search, type Route } from '../routing';

/**
 * Service-level targets and compliance are read like the work orders they measure.
 * Changing targets is workspace configuration, held by planners and above under
 * assets:write like crafts.
 */
export const slaRoutes: Route[] = [
  {
    pattern: 'sla/targets',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: ({ db, user, requestId }) =>
          json(listSlaTargets(db, user.id), requestId),
      },
    },
  },
  {
    pattern: 'sla/targets/:priority',
    versioned: 'from-zero',
    operations: {
      PATCH: {
        access: 'assets:write',
        handle: async (context) =>
          json(
            patchSlaTarget(
              context.db,
              context.user.id,
              contract.slaPrioritySchema.parse(context.params.priority),
              await body(context, contract.slaTargetPatchSchema, 2000),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'reports/sla',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) => {
          const filters = search(context, contract.slaReportFiltersSchema);
          detectSlaBreaches(context.db, context.user.id, context.now);
          return json(
            slaReport(context.db, context.user.id, filters, context.now),
            context.requestId
          );
        },
      },
    },
  },
];
