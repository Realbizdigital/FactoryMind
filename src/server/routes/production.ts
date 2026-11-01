import * as contract from '../contracts';
import { json } from '../http';
import * as production from '../operations/production';
import { body, search, type Route } from '../routing';

export const productionRoutes: Route[] = [
  {
    pattern: 'production-runs',
    operations: {
      GET: {
        access: 'production:read',
        handle: (context) =>
          json(
            production.listProductionRuns(
              context.db,
              context.user.id,
              search(context, contract.productionRunFiltersSchema)
            ),
            context.requestId
          ),
      },
      POST: {
        access: 'production:write',
        handle: async (context) =>
          json(
            production.createProductionRun(
              context.db,
              context.user.id,
              await body(context, contract.productionRunSchema, 16000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
    },
  },
  {
    pattern: 'production-runs/:id',
    versioned: true,
    operations: {
      GET: {
        access: 'production:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            production.getProductionRun(
              db,
              user.id,
              contract.idSchema.parse(params.id)
            ),
            requestId
          ),
      },
      PATCH: {
        access: 'production:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            production.patchProductionRun(
              context.db,
              context.user.id,
              id,
              await body(context, contract.productionRunPatchSchema, 16000),
              context.now
            ),
            context.requestId
          );
        },
      },
      DELETE: {
        access: 'production:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          const input = await body(context, contract.versionSchema, 1000);
          production.deleteProductionRun(
            context.db,
            context.user.id,
            id,
            input.version,
            context.now
          );
          return new Response(null, { status: 204 });
        },
      },
    },
  },
  {
    pattern: 'oee',
    operations: {
      GET: {
        access: 'production:read',
        handle: (context) =>
          json(
            production.oeeReport(
              context.db,
              context.user.id,
              search(context, contract.oeeFiltersSchema),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
];
