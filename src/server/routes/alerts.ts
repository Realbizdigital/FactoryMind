import * as contract from '../contracts';
import { json } from '../http';
import * as alerts from '../operations/alerts';
import { body, search, type Route } from '../routing';

export const alertRoutes: Route[] = [
  {
    pattern: 'alert-rules',
    operations: {
      GET: {
        access: 'alerts:read',
        handle: (context) =>
          json(
            alerts.listAlertRules(
              context.db,
              context.user.id,
              search(context, contract.alertRuleFiltersSchema)
            ),
            context.requestId
          ),
      },
      POST: {
        access: 'alerts:write',
        handle: async (context) =>
          json(
            alerts.createAlertRule(
              context.db,
              context.user.id,
              await body(context, contract.alertRuleSchema, 4000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
    },
  },
  {
    pattern: 'alert-rules/:id',
    versioned: true,
    operations: {
      GET: {
        access: 'alerts:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            alerts.getAlertRule(
              db,
              user.id,
              contract.idSchema.parse(params.id)
            ),
            requestId
          ),
      },
      PATCH: {
        access: 'alerts:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            alerts.patchAlertRule(
              context.db,
              context.user.id,
              id,
              await body(context, contract.alertRulePatchSchema, 4000),
              context.now
            ),
            context.requestId
          );
        },
      },
      DELETE: {
        access: 'alerts:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          const input = await body(context, contract.versionSchema, 1000);
          alerts.deleteAlertRule(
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
    pattern: 'alerts',
    operations: {
      GET: {
        access: 'alerts:read',
        handle: (context) =>
          json(
            alerts.listAlerts(
              context.db,
              context.user.id,
              search(context, contract.alertFiltersSchema)
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'alerts/:id',
    versioned: true,
    operations: {
      GET: {
        access: 'alerts:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            alerts.getAlert(db, user.id, contract.idSchema.parse(params.id)),
            requestId
          ),
      },
      PATCH: {
        access: 'alerts:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            alerts.patchAlert(
              context.db,
              context.user.id,
              id,
              await body(context, contract.alertPatchSchema, 1000),
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
];
