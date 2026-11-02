import * as contract from '../contracts';
import { json } from '../http';
import * as technicians from '../operations/technicians';
import { detectSlaBreaches } from '../operations/sla';
import { myWork } from '../operations/work-orders';
import { body, search, type Route } from '../routing';

/**
 * Crafts and technicians are read like work orders. Changing them is workspace
 * configuration, held by planners and above under assets:write like the failure catalogue.
 * My work is the signed-in person's own queue; an API token acts as its owner.
 */
export const technicianRoutes: Route[] = [
  {
    pattern: 'crafts',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: ({ db, user, requestId }) =>
          json(technicians.listCrafts(db, user.id), requestId),
      },
      POST: {
        access: 'assets:write',
        handle: async (context) =>
          json(
            technicians.createCraft(
              context.db,
              context.user.id,
              await body(context, contract.craftCreateSchema, 2000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
    },
  },
  {
    pattern: 'crafts/:id',
    versioned: true,
    operations: {
      PATCH: {
        access: 'assets:write',
        handle: async (context) =>
          json(
            technicians.patchCraft(
              context.db,
              context.user.id,
              contract.idSchema.parse(context.params.id),
              await body(context, contract.craftPatchSchema, 2000),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'my-work',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) => {
          const page = search(context, contract.paginationSchema);
          detectSlaBreaches(context.db, context.user.id, context.now);
          return json(
            myWork(
              context.db,
              context.user.id,
              context.actor.id,
              page,
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'technicians',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) =>
          json(
            technicians.listTechnicians(
              context.db,
              context.user.id,
              search(context, contract.technicianFiltersSchema)
            ),
            context.requestId
          ),
      },
      POST: {
        access: 'assets:write',
        handle: async (context) =>
          json(
            technicians.createTechnician(
              context.db,
              context.user.id,
              await body(context, contract.technicianSchema, 4000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
    },
  },
  {
    pattern: 'technicians/:id',
    versioned: true,
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            technicians.getTechnician(
              db,
              user.id,
              contract.idSchema.parse(params.id)
            ),
            requestId
          ),
      },
      PATCH: {
        access: 'assets:write',
        handle: async (context) =>
          json(
            technicians.patchTechnician(
              context.db,
              context.user.id,
              contract.idSchema.parse(context.params.id),
              await body(context, contract.technicianPatchSchema, 4000),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
];
