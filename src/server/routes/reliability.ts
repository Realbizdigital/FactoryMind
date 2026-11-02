import * as contract from '../contracts';
import { json } from '../http';
import * as operations from '../operations';
import { body, search, type Route } from '../routing';

/** Failure analysis (Pareto, Weibull, growth, MTBF/MTTR) and the failure code catalogue. */
export const reliabilityRoutes: Route[] = [
  {
    pattern: 'reliability/pareto',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) =>
          json(
            operations.failurePareto(
              context.db,
              context.user.id,
              search(context, contract.paretoFiltersSchema),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'reliability/weibull',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) =>
          json(
            operations.weibullAnalysis(
              context.db,
              context.user.id,
              search(context, contract.weibullFiltersSchema),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'reliability/growth',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) =>
          json(
            operations.reliabilityGrowth(
              context.db,
              context.user.id,
              search(context, contract.growthFiltersSchema),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'failure-codes',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: ({ db, user, requestId }) =>
          json(operations.failureCatalog(db, user.id), requestId),
      },
      POST: {
        // The catalogue is workspace configuration: planners and above, like assets.
        access: 'assets:write',
        handle: async (context) =>
          json(
            operations.createFailureCode(
              context.db,
              context.user.id,
              await body(context, contract.failureCodeCreateSchema, 2000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
    },
  },
  {
    pattern: 'failure-codes/:id',
    operations: {
      PATCH: {
        access: 'assets:write',
        handle: async (context) =>
          json(
            operations.patchFailureCode(
              context.db,
              context.user.id,
              contract.idSchema.parse(context.params.id),
              await body(context, contract.failureCodePatchSchema, 2000),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'reliability',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) =>
          json(
            operations.reliabilityReport(
              context.db,
              context.user.id,
              search(context, contract.reliabilityFiltersSchema),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
];
