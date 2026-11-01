import * as contract from '../contracts';
import { json } from '../http';
import * as requests from '../operations/work-requests';
import {
  body,
  search,
  type AuthenticatedContext,
  type Route,
} from '../routing';
import { roleAllows } from '../teams';

/**
 * The member acting in a shared workspace, or null for its owner, the token used, and
 * whether the token's scopes or the member's role allow reading requests.
 */
function actorOf(context: AuthenticatedContext): requests.RequestActor {
  return {
    memberId: context.actor.id === context.user.id ? null : context.actor.id,
    tokenId: context.access?.credential.id ?? null,
    readsRequests: context.access
      ? context.access.credential.scopes.includes('work-orders:read')
      : roleAllows(context.role, 'work-orders:read'),
  };
}

/**
 * Reporting needs only requests:write, which every workspace role holds. Requests are read
 * like work orders, and turning one into work (or declining it) needs work-orders:write.
 */
export const workRequestRoutes: Route[] = [
  {
    pattern: 'work-requests',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) =>
          json(
            requests.listWorkRequests(
              context.db,
              context.user.id,
              search(context, contract.workRequestFiltersSchema)
            ),
            context.requestId
          ),
      },
      POST: {
        access: 'requests:write',
        handle: async (context) =>
          json(
            requests.createWorkRequest(
              context.db,
              context.user.id,
              actorOf(context),
              await body(context, contract.workRequestSchema, 16000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
    },
  },
  {
    pattern: 'work-requests/:id',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            requests.getWorkRequest(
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
    pattern: 'work-requests/:id/accept',
    operations: {
      POST: {
        access: 'work-orders:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            requests.acceptWorkRequest(
              context.db,
              context.user.id,
              actorOf(context),
              id,
              await body(context, contract.workRequestAcceptSchema, 8000),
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
    pattern: 'work-requests/:id/decline',
    operations: {
      POST: {
        access: 'work-orders:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            requests.declineWorkRequest(
              context.db,
              context.user.id,
              actorOf(context),
              id,
              await body(context, contract.workRequestDeclineSchema, 8000),
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
];
