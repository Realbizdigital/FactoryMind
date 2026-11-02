import { calculatePlan, planSchema } from '@/lib/capacity-plan';
import manifest from '../../../package.json';
import { analyzeLine, lineSchema } from '@/lib/line-balance';
import * as contract from '../contracts';
import { json } from '../http';
import * as operations from '../operations';
import { summarizeTelemetry } from '../telemetry-summary';
import { analyzeTelemetry } from '../telemetry-anomalies';
import {
  body,
  callerMay,
  callerOf,
  search,
  type AuthenticatedContext,
  type Route,
  type RouteContext,
} from '../routing';
import { ApiError } from '../errors';
import { auditView } from '../teams';
import {
  AUDIT_VERIFY_RATE,
  AUDIT_VERIFY_WORKSPACE_RATE,
  reportWithoutHashes,
  verifyAuditChainInBackground,
} from '../audit';
import { consumeLimits } from '../rate-limit';

/** Asset-bound tokens see only their own asset, so they cannot read its place in a tree. */
function refuseBoundTree(context: RouteContext) {
  if (context.access?.credential.assetId)
    throw new ApiError(
      403,
      'ASSET_BOUND_TOKEN',
      'Asset-bound API tokens cannot read the asset hierarchy.'
    );
}

/** A page of the audit stream, with its cursor in headers so line formats carry it too. */
function auditStreamResponse(
  context: AuthenticatedContext,
  page: operations.AuditStreamPage,
  format: 'json' | 'ndjson' | 'cef'
) {
  const response =
    format === 'json'
      ? json(page, context.requestId)
      : new Response(
          format === 'ndjson'
            ? operations.auditStreamNdjson(page)
            : operations.auditStreamCef(page, {
                accountId: context.user.id,
                version: manifest.version,
              }),
          {
            headers: {
              'Content-Type':
                format === 'ndjson'
                  ? 'application/x-ndjson; charset=utf-8'
                  : 'text/plain; charset=utf-8',
            },
          }
        );
  response.headers.set('X-Audit-Next', String(page.next));
  response.headers.set('X-Audit-Head', String(page.head));
  return response;
}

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
              filters.offset,
              auditView(context.role)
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
  {
    pattern: 'work-orders',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) => {
          const filters = search(context, contract.orderFiltersSchema);
          operations.detectSlaBreaches(
            context.db,
            context.user.id,
            context.now
          );
          return json(
            operations.listOrders(
              context.db,
              context.user.id,
              filters,
              context.now
            ),
            context.requestId
          );
        },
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
    versioned: true,
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: ({ db, user, params, now, requestId }) => {
          const id = contract.idSchema.parse(params.id);
          operations.detectSlaBreaches(db, user.id, now);
          return json(operations.getOrder(db, user.id, id, now), requestId);
        },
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
              { closesPermits: callerMay(context, 'assets:write') },
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'audit/verify',
    operations: {
      GET: {
        access: 'audit:read',
        handle: async (context) => {
          const { db, user, role, requestId, now } = context;
          consumeLimits(
            db,
            callerOf(context),
            [
              { scope: 'audit-verify', ...AUDIT_VERIFY_RATE },
              {
                scope: 'audit-verify-workspace',
                subject: user.id,
                ...AUDIT_VERIFY_WORKSPACE_RATE,
              },
            ],
            now
          );
          const report = await verifyAuditChainInBackground(db, user.id);
          return json(
            auditView(role).chainHashes ? report : reportWithoutHashes(report),
            requestId
          );
        },
      },
    },
  },
  {
    pattern: 'audit/stream',
    operations: {
      GET: {
        access: 'audit:read',
        handle: (context) => {
          const input = search(context, contract.auditStreamSchema);
          consumeLimits(
            context.db,
            callerOf(context),
            [{ scope: 'audit-stream', ...operations.AUDIT_STREAM_RATE }],
            context.now
          );
          return auditStreamResponse(
            context,
            operations.readAuditStream(
              context.db,
              context.user.id,
              input,
              auditView(context.role)
            ),
            input.format
          );
        },
      },
    },
  },
  {
    pattern: 'meter-plans',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) =>
          json(
            operations.listMeterPlans(
              context.db,
              context.user.id,
              search(context, contract.meterPlanFiltersSchema)
            ),
            context.requestId
          ),
      },
      POST: {
        access: 'work-orders:write',
        handle: async (context) =>
          json(
            operations.createMeterPlan(
              context.db,
              context.user.id,
              await body(context, contract.meterPlanSchema, 12000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
    },
  },
  {
    pattern: 'meter-plans/:id',
    versioned: true,
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) =>
          json(
            operations.getMeterPlan(
              context.db,
              context.user.id,
              contract.idSchema.parse(context.params.id)
            ),
            context.requestId
          ),
      },
      PATCH: {
        access: 'work-orders:write',
        handle: async (context) =>
          json(
            operations.patchMeterPlan(
              context.db,
              context.user.id,
              contract.idSchema.parse(context.params.id),
              await body(context, contract.meterPlanPatchSchema, 12000),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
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
