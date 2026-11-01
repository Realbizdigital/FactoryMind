import * as contract from '../contracts';
import { json } from '../http';
import * as checklists from '../operations/checklists';
import { body, type Route } from '../routing';

export const checklistRoutes: Route[] = [
  {
    pattern: 'work-orders/:id/checklist',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            checklists.getChecklist(
              db,
              user.id,
              contract.idSchema.parse(params.id)
            ),
            requestId
          ),
      },
      POST: {
        access: 'work-orders:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            checklists.addChecklistItem(
              context.db,
              context.user.id,
              id,
              await body(context, contract.checklistItemSchema, 2000),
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
    pattern: 'work-orders/:id/checklist/:itemId',
    operations: {
      PATCH: {
        access: 'work-orders:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          const itemId = contract.idSchema.parse(context.params.itemId);
          return json(
            checklists.patchChecklistItem(
              context.db,
              context.user.id,
              id,
              itemId,
              await body(context, contract.checklistPatchSchema, 2000),
              context.now
            ),
            context.requestId
          );
        },
      },
      DELETE: {
        access: 'work-orders:write',
        handle: ({ db, user, params, now, requestId }) =>
          json(
            checklists.deleteChecklistItem(
              db,
              user.id,
              contract.idSchema.parse(params.id),
              contract.idSchema.parse(params.itemId),
              now
            ),
            requestId
          ),
      },
    },
  },
];
