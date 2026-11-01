import * as contract from '../contracts';
import { json } from '../http';
import { listSlaTargets, patchSlaTarget } from '../operations/sla';
import { body, type Route } from '../routing';

/**
 * Service-level targets are read like the work orders they measure. Changing them is
 * workspace configuration, held by planners and above under assets:write like crafts.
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
];
