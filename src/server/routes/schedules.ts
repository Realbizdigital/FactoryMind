import * as contract from '../contracts';
import { json } from '../http';
import * as schedules from '../operations/schedules';
import { body, search, type Route } from '../routing';

export const scheduleRoutes: Route[] = [
  {
    pattern: 'maintenance-schedules',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) =>
          json(
            schedules.listSchedules(
              context.db,
              context.user.id,
              search(context, contract.scheduleFiltersSchema)
            ),
            context.requestId
          ),
      },
      POST: {
        access: 'work-orders:write',
        handle: async (context) =>
          json(
            schedules.createSchedule(
              context.db,
              context.user.id,
              await body(context, contract.scheduleSchema, 12000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
    },
  },
  {
    pattern: 'maintenance-schedules/run',
    operations: {
      POST: {
        access: 'work-orders:write',
        handle: ({ db, user, now, requestId }) =>
          json(schedules.runSchedules(db, user.id, now), requestId),
      },
    },
  },
  {
    pattern: 'maintenance-schedules/:id',
    versioned: true,
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            schedules.getSchedule(
              db,
              user.id,
              contract.idSchema.parse(params.id)
            ),
            requestId
          ),
      },
      PATCH: {
        access: 'work-orders:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            schedules.patchSchedule(
              context.db,
              context.user.id,
              id,
              await body(context, contract.schedulePatchSchema, 12000),
              context.now
            ),
            context.requestId
          );
        },
      },
      DELETE: {
        access: 'work-orders:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          const input = await body(context, contract.versionSchema, 1000);
          schedules.deleteSchedule(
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
];
