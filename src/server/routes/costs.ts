import * as contract from '../contracts';
import { json } from '../http';
import * as costs from '../operations/costs';
import { body, search, type Route } from '../routing';

export const costRoutes: Route[] = [
  {
    pattern: 'work-orders/:id/parts',
    operations: {
      POST: {
        access: 'inventory:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            costs.bookPart(
              context.db,
              context.user.id,
              id,
              await body(context, contract.orderPartSchema, 2000),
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
    pattern: 'work-orders/:id/labor',
    operations: {
      POST: {
        access: 'work-orders:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            costs.addLabor(
              context.db,
              context.user.id,
              id,
              await body(context, contract.laborSchema, 2000),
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
    pattern: 'work-orders/:id/labor/:entryId',
    operations: {
      DELETE: {
        access: 'work-orders:write',
        handle: ({ db, user, params, now, requestId }) =>
          json(
            costs.deleteLabor(
              db,
              user.id,
              contract.idSchema.parse(params.id),
              contract.idSchema.parse(params.entryId),
              now
            ),
            requestId
          ),
      },
    },
  },
  {
    pattern: 'work-orders/:id/costs',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            costs.orderCosts(db, user.id, contract.idSchema.parse(params.id)),
            requestId
          ),
      },
    },
  },
  {
    pattern: 'maintenance-costs',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) =>
          json(
            costs.maintenanceCosts(
              context.db,
              context.user.id,
              search(context, contract.maintenanceCostFiltersSchema),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
];
