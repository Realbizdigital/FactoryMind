import { calculatePlan, planSchema } from '@/lib/capacity-plan';
import { analyzeLine, lineSchema } from '@/lib/line-balance';
import * as contract from '../contracts';
import { json } from '../http';
import * as operations from '../operations';
import { summarizeTelemetry } from '../telemetry-summary';
import { analyzeTelemetry } from '../telemetry-anomalies';
import { body, search, type Route } from '../routing';

export const operationRoutes: Route[] = [
  {
    pattern: 'summary',
    operations: {
      GET: {
        access: 'summary:read',
        handle: ({ db, user, now, requestId }) =>
          json(operations.dashboardSummary(db, user.id, now), requestId),
      },
    },
  },
  {
    pattern: 'audit',
    operations: {
      GET: {
        access: 'audit:read',
        handle: (context) => {
          const filters = search(context, contract.paginationSchema);
          return json(
            operations.listAudit(
              context.db,
              context.user.id,
              filters.limit,
              filters.offset
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'assets',
    operations: {
      GET: {
        access: 'assets:read',
        handle: (context) => {
          const filters = search(context, contract.paginationSchema);
          const boundAsset = context.access?.credential.assetId;
          if (boundAsset)
            return json(
              {
                items:
                  filters.offset === 0
                    ? [
                        operations.getAsset(
                          context.db,
                          context.user.id,
                          boundAsset
                        ),
                      ]
                    : [],
                total: 1,
                limit: filters.limit,
                offset: filters.offset,
              },
              context.requestId
            );
          return json(
            operations.listAssets(
              context.db,
              context.user.id,
              filters.limit,
              filters.offset
            ),
            context.requestId
          );
        },
      },
      POST: {
        access: 'assets:write',
        handle: async (context) =>
          json(
            operations.createAsset(
              context.db,
              context.user.id,
              await body(context, contract.assetSchema, 8000),
              context.now
            ),
            context.requestId,
            201
          ),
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
          return json(
            operations.patchAsset(
              context.db,
              context.user.id,
              id,
              await body(context, contract.assetPatchSchema, 8000),
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'work-orders',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) =>
          json(
            operations.listOrders(
              context.db,
              context.user.id,
              search(context, contract.orderFiltersSchema)
            ),
            context.requestId
          ),
      },
      POST: {
        access: 'work-orders:write',
        handle: async (context) =>
          json(
            operations.createOrder(
              context.db,
              context.user.id,
              await body(context, contract.orderSchema, 12000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
    },
  },
  {
    pattern: 'work-orders/:id',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            operations.getOrder(
              db,
              user.id,
              contract.idSchema.parse(params.id)
            ),
            requestId
          ),
      },
      PATCH: {
        access: 'work-orders:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            operations.patchOrder(
              context.db,
              context.user.id,
              id,
              await body(context, contract.orderPatchSchema, 12000),
              context.now
            ),
            context.requestId
          );
        },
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
  {
    pattern: 'planning/calculate',
    operations: {
      POST: {
        access: 'planning:calculate',
        handle: async (context) =>
          json(
            calculatePlan(await body(context, planSchema, 8000)),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'planning/line',
    operations: {
      POST: {
        access: 'planning:calculate',
        handle: async (context) =>
          json(
            analyzeLine(await body(context, lineSchema, 16000)),
            context.requestId
          ),
      },
    },
  },
];
