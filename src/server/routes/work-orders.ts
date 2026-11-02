import * as contract from '../contracts';
import { json } from '../http';
import * as operations from '../operations';
import { body, callerMay, search, type Route } from '../routing';

export const workOrderRoutes: Route[] = [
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
];
