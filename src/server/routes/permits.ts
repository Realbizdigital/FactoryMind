import * as contract from '../contracts';
import { json } from '../http';
import * as isolation from '../operations/isolation';
import { body, search, type Route } from '../routing';

/**
 * Lockout/tagout. An asset's isolation procedure is read with the asset and written by
 * planners and above (assets:write), like the rest of the asset record. Issuing and closing
 * a permit is the same authority: it decides when equipment is handed over for work and
 * handed back. Recording isolations applied, verified and removed is the work itself
 * (work-orders:write), and permits are read like work orders.
 */
export const permitRoutes: Route[] = [
  {
    pattern: 'assets/:id/isolation-procedure',
    versioned: 'from-zero',
    operations: {
      GET: {
        access: 'assets:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            isolation.getIsolationProcedure(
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
            isolation.patchIsolationProcedure(
              context.db,
              context.user.id,
              id,
              await body(
                context,
                contract.isolationProcedurePatchSchema,
                80000
              ),
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'permits',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) =>
          json(
            isolation.listPermits(
              context.db,
              context.user.id,
              search(context, contract.permitFiltersSchema)
            ),
            context.requestId
          ),
      },
      POST: {
        access: 'assets:write',
        handle: async (context) =>
          json(
            isolation.issuePermit(
              context.db,
              context.user.id,
              await body(context, contract.permitSchema, 4000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
    },
  },
  {
    pattern: 'permits/:id',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            isolation.getPermit(
              db,
              user.id,
              contract.idSchema.parse(params.id)
            ),
            requestId
          ),
      },
    },
  },
  {
    pattern: 'permits/:id/steps',
    operations: {
      POST: {
        access: 'work-orders:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            isolation.recordIsolationStep(
              context.db,
              context.user.id,
              id,
              await body(context, contract.isolationStepSchema, 2000),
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
    pattern: 'permits/:id/close',
    operations: {
      POST: {
        access: 'assets:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            isolation.closePermit(
              context.db,
              context.user.id,
              id,
              await body(context, contract.versionSchema, 1000),
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
];
