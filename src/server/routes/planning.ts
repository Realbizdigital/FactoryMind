import * as contract from '../contracts';
import { json } from '../http';
import { capacityReport } from '../operations/capacity';
import { search, type Route } from '../routing';

/** Maintenance capacity by week, read by every role like the work orders it adds up. */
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
];
