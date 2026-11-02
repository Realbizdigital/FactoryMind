import * as contract from '../contracts';
import { json } from '../http';
import { capacityReport } from '../operations/capacity';
import { levelSchedule } from '../operations/levelling';
import { body, callerOf, search, type Route } from '../routing';

/**
 * Maintenance capacity by week is read by every role, like the work orders it adds up.
 * Levelling moves orders between weeks, which work-orders:write already allows one order
 * at a time, so it needs that scope and no more.
 */
export const planningRoutes: Route[] = [
  {
    pattern: 'planning/capacity',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) =>
          json(
            capacityReport(
              context.db,
              context.user.id,
              search(context, contract.capacityFiltersSchema),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'planning/schedule/level',
    operations: {
      POST: {
        access: 'work-orders:write',
        handle: async (context) =>
          json(
            levelSchedule(
              context.db,
              context.user.id,
              callerOf(context),
              await body(context, contract.scheduleLevelSchema, 2000),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
];
