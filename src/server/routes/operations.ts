import { calculatePlan, planSchema } from '@/lib/capacity-plan';
import { analyzeLine, lineSchema } from '@/lib/line-balance';
import * as contract from '../contracts';
import { json } from '../http';
import * as operations from '../operations';
import { body, search, type Route } from '../routing';
import { assetRoutes } from './assets';
import { auditRoutes } from './audit';
import { reliabilityRoutes } from './reliability';
import { workOrderRoutes } from './work-orders';

/** The dashboard summary, assets, work orders, meter plans, reliability and the planning calculators. */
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
  ...auditRoutes,
  ...assetRoutes,
  ...workOrderRoutes,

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

  ...reliabilityRoutes,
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
