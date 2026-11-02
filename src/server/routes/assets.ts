import * as contract from '../contracts';
import { json } from '../http';
import * as operations from '../operations';
import { summarizeTelemetry } from '../telemetry-summary';
import { analyzeTelemetry } from '../telemetry-anomalies';
import { body, search, type Route, type RouteContext } from '../routing';
import { ApiError } from '../errors';

/** Asset-bound tokens see only their own asset, so they cannot read its place in a tree. */
function refuseBoundTree(context: RouteContext) {
  if (context.access?.credential.assetId)
    throw new ApiError(
      403,
      'ASSET_BOUND_TOKEN',
      'Asset-bound API tokens cannot read the asset hierarchy.'
    );
}

/** Assets, their place in the hierarchy and their telemetry. */
export const assetRoutes: Route[] = [
  {
    pattern: 'assets',
    operations: {
      GET: {
        access: 'assets:read',
        handle: (context) => {
          const filters = search(context, contract.assetFiltersSchema);
          const boundAsset = context.access?.credential.assetId;
          if (boundAsset && filters.parentId) refuseBoundTree(context);
          if (boundAsset) {
            const own = operations.getAsset(
              context.db,
              context.user.id,
              boundAsset
            );
            const listed =
              !filters.riskClass ||
              own.criticality?.riskClass === filters.riskClass;
            return json(
              {
                items: listed && filters.offset === 0 ? [own] : [],
                total: listed ? 1 : 0,
                limit: filters.limit,
                offset: filters.offset,
              },
              context.requestId
            );
          }
          return json(
            operations.listAssets(context.db, context.user.id, filters),
            context.requestId
          );
        },
      },
      POST: {
        access: 'assets:write',
        handle: async (context) => {
          // Asset-bound tokens cannot hold assets:write, so writes need no binding check.
          const input = await body(context, contract.assetSchema, 8000);
          return json(
            operations.createAsset(
              context.db,
              context.user.id,
              input,
              context.now
            ),
            context.requestId,
            201
          );
        },
      },
    },
  },
  {
    pattern: 'assets/:id/hierarchy',
    operations: {
      GET: {
        access: 'assets:read',
        handle: (context) => {
          refuseBoundTree(context);
          return json(
            operations.assetHierarchy(
              context.db,
              context.user.id,
              contract.idSchema.parse(context.params.id)
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'assets/:id/telemetry/summary',
    operations: {
      GET: {
        access: 'telemetry:read',
        handle: (context) =>
          json(
            summarizeTelemetry(
              context.db,
              context.user.id,
              contract.idSchema.parse(context.params.id),
              search(context, contract.telemetrySummarySchema),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'assets/:id/telemetry/anomalies',
    operations: {
      GET: {
        access: 'telemetry:read',
        handle: (context) =>
          json(
            analyzeTelemetry(
              context.db,
              context.user.id,
              contract.idSchema.parse(context.params.id),
              search(context, contract.telemetryAnomalySchema),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'assets/:id/telemetry',
    operations: {
      GET: {
        access: 'telemetry:read',
        handle: (context) =>
          json(
            operations.listTelemetry(
              context.db,
              context.user.id,
              contract.idSchema.parse(context.params.id),
              search(context, contract.telemetryFiltersSchema)
            ),
            context.requestId
          ),
      },
      POST: {
        access: 'telemetry:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            operations.ingestTelemetry(
              context.db,
              context.user.id,
              id,
              await body(context, contract.telemetrySchema, 256000),
              context.now
            ),
            context.requestId,
            201
          );
        },
      },
    },
  },
  {
    pattern: 'assets/:id',
    versioned: true,
    operations: {
      GET: {
        access: 'assets:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            operations.getAsset(
              db,
              user.id,
              contract.idSchema.parse(params.id)
            ),
            requestId
          ),
      },
      PATCH: {
        access: 'assets:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          const input = await body(context, contract.assetPatchSchema, 8000);
          return json(
            operations.patchAsset(
              context.db,
              context.user.id,
              id,
              input,
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
];
