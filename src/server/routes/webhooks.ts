import * as contract from '../contracts';
import { json } from '../http';
import * as operations from '../operations';
import { body, search, type Route } from '../routing';

/** Webhook management needs a browser session: it can send account events off-site. */
export const webhookRoutes: Route[] = [
  {
    pattern: 'account/webhooks',
    operations: {
      GET: {
        access: 'session',
        handle: ({ db, user, requestId }) =>
          json(operations.listWebhooks(db, user.id), requestId),
      },
      POST: {
        access: 'session',
        handle: async (context) =>
          json(
            await operations.createWebhook(
              context.db,
              context.user,
              await body(context, operations.webhookCreateSchema, 8000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
    },
  },
  {
    pattern: 'account/webhooks/:id',
    versioned: true,
    operations: {
      GET: {
        access: 'session',
        handle: ({ db, user, params, requestId }) =>
          json(
            operations.getWebhook(
              db,
              user.id,
              contract.idSchema.parse(params.id)
            ),
            requestId
          ),
      },
      PATCH: {
        access: 'session',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            await operations.patchWebhook(
              context.db,
              context.user,
              id,
              await body(context, operations.webhookPatchSchema, 8000),
              context.now
            ),
            context.requestId
          );
        },
      },
      DELETE: {
        access: 'session',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          const { version } = await body(
            context,
            operations.webhookVersionSchema,
            1000
          );
          operations.deleteWebhook(
            context.db,
            context.user.id,
            id,
            version,
            context.now
          );
          return json({ deleted: true }, context.requestId);
        },
      },
    },
  },
  {
    pattern: 'account/webhooks/:id/rotate-secret',
    operations: {
      POST: {
        access: 'session',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            await operations.rotateWebhookSecret(
              context.db,
              context.user,
              id,
              await body(context, operations.webhookRotateSchema, 1000),
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'account/webhooks/:id/test',
    operations: {
      POST: {
        access: 'session',
        handle: async ({ db, user, params, now, requestId }) =>
          json(
            await operations.testWebhook(
              db,
              user.id,
              contract.idSchema.parse(params.id),
              now
            ),
            requestId
          ),
      },
    },
  },
  {
    pattern: 'account/webhooks/:id/deliveries',
    operations: {
      GET: {
        access: 'session',
        handle: (context) =>
          json(
            operations.listDeliveries(
              context.db,
              context.user.id,
              contract.idSchema.parse(context.params.id),
              search(context, operations.deliveryFiltersSchema)
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'account/webhooks/:id/deliveries/:deliveryId/redeliver',
    operations: {
      POST: {
        access: 'session',
        handle: ({ db, user, params, now, requestId }) =>
          json(
            operations.redeliver(
              db,
              user.id,
              contract.idSchema.parse(params.id),
              contract.idSchema.parse(params.deliveryId),
              now
            ),
            requestId,
            201
          ),
      },
    },
  },
];
