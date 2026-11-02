import * as contract from '../contracts';
import { json } from '../http';
import * as inventory from '../operations/inventory';
import * as purchasing from '../operations/purchase-orders';
import * as optimisation from '../operations/stock-optimisation';
import { body, callerOf, search, type Route } from '../routing';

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
    versioned: true,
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
  {
    pattern: 'inventory/optimisation',
    operations: {
      GET: {
        access: 'inventory:read',
        handle: (context) =>
          json(
            optimisation.stockOptimisation(
              context.db,
              context.user.id,
              callerOf(context),
              search(context, contract.optimisationFiltersSchema),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'inventory/optimisation/apply',
    operations: {
      POST: {
        access: 'inventory:write',
        handle: async (context) =>
          json(
            optimisation.applyStockOptimisation(
              context.db,
              context.user.id,
              await body(context, contract.optimisationApplySchema, 24000),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'purchase-orders',
    operations: {
      GET: {
        access: 'inventory:read',
        handle: (context) =>
          json(
            purchasing.listPurchaseOrders(
              context.db,
              context.user.id,
              search(context, contract.purchaseOrderFiltersSchema)
            ),
            context.requestId
          ),
      },
      POST: {
        access: 'inventory:write',
        handle: async (context) =>
          json(
            purchasing.createPurchaseOrder(
              context.db,
              context.user.id,
              await body(context, contract.purchaseOrderSchema, 32000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
    },
  },
  {
    pattern: 'purchase-orders/from-reorder',
    operations: {
      POST: {
        access: 'inventory:write',
        handle: async (context) =>
          json(
            purchasing.draftReorderPurchase(
              context.db,
              context.user.id,
              await body(context, contract.reorderDraftSchema, 16000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
    },
  },
  {
    pattern: 'purchase-orders/:id',
    versioned: true,
    operations: {
      GET: {
        access: 'inventory:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            purchasing.getPurchaseOrder(
              db,
              user.id,
              contract.idSchema.parse(params.id)
            ),
            requestId
          ),
      },
      PATCH: {
        access: 'inventory:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            purchasing.patchPurchaseOrder(
              context.db,
              context.user.id,
              id,
              await body(context, contract.purchaseOrderPatchSchema, 32000),
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'purchase-orders/:id/receipts',
    operations: {
      POST: {
        access: 'inventory:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            purchasing.receivePurchaseOrder(
              context.db,
              context.user.id,
              id,
              await body(context, contract.purchaseReceiptSchema, 24000),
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
