import * as contract from '../contracts';
import { json } from '../http';
import * as inventory from '../operations/inventory';
import { body, search, type Route } from '../routing';

export const inventoryRoutes: Route[] = [
  {
    pattern: 'parts',
    operations: {
      GET: {
        access: 'inventory:read',
        handle: (context) =>
          json(
            inventory.listParts(
              context.db,
              context.user.id,
              search(context, contract.partFiltersSchema)
            ),
            context.requestId
          ),
      },
      POST: {
        access: 'inventory:write',
        handle: async (context) =>
          json(
            inventory.createPart(
              context.db,
              context.user.id,
              await body(context, contract.partSchema, 4000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
    },
  },
  {
    pattern: 'parts/:id',
    operations: {
      GET: {
        access: 'inventory:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            inventory.getPart(db, user.id, contract.idSchema.parse(params.id)),
            requestId
          ),
      },
      PATCH: {
        access: 'inventory:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            inventory.patchPart(
              context.db,
              context.user.id,
              id,
              await body(context, contract.partPatchSchema, 4000),
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'parts/:id/transactions',
    operations: {
      GET: {
        access: 'inventory:read',
        handle: (context) => {
          const page = search(context, contract.paginationSchema);
          return json(
            inventory.listPartTransactions(
              context.db,
              context.user.id,
              contract.idSchema.parse(context.params.id),
              page.limit,
              page.offset
            ),
            context.requestId
          );
        },
      },
      POST: {
        access: 'inventory:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            inventory.moveStock(
              context.db,
              context.user.id,
              id,
              await body(context, contract.stockMovementSchema, 2000),
              context.now
            ),
            context.requestId,
            201
          );
        },
      },
    },
  },
];
