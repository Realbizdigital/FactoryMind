import * as contract from '../contracts';
import { json } from '../http';
import { body, type Route } from '../routing';
import * as teams from '../teams';

/** Membership of other workspaces (personal) and management of one's own team (admins). */
export const teamRoutes: Route[] = [
  {
    pattern: 'account/memberships',
    operations: {
      GET: {
        access: 'session',
        team: 'personal',
        handle: ({ db, actor, requestId }) =>
          json(teams.membershipsFor(db, actor), requestId),
      },
    },
  },
  {
    pattern: 'account/memberships/accept',
    operations: {
      POST: {
        access: 'session',
        team: 'personal',
        handle: async (context) => {
          const { code } = await body(
            context,
            teams.invitationAcceptSchema,
            1000
          );
          return json(
            teams.acceptInvitation(
              context.db,
              context.actor,
              code,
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
    pattern: 'account/memberships/active',
    operations: {
      POST: {
        access: 'session',
        team: 'personal',
        handle: async (context) => {
          const { workspaceId } = await body(
            context,
            teams.activeWorkspaceSchema,
            1000
          );
          return json(
            teams.selectWorkspace(
              context.db,
              context.actor,
              context.sessionToken!,
              workspaceId
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'account/memberships/:workspaceId',
    operations: {
      DELETE: {
        access: 'session',
        team: 'personal',
        handle: ({ db, actor, params, now, requestId }) =>
          json(
            teams.removeMember(
              db,
              contract.idSchema.parse(params.workspaceId),
              'self',
              actor.id,
              now
            ),
            requestId
          ),
      },
    },
  },
  {
    pattern: 'account/team',
    operations: {
      GET: {
        access: 'session',
        team: 'admin',
        handle: ({ db, user, now, requestId }) =>
          json(teams.getTeam(db, user.id, now), requestId),
      },
      PATCH: {
        access: 'session',
        team: 'owner',
        handle: async (context) =>
          json(
            teams.updateTeamSettings(
              context.db,
              context.user.id,
              await body(context, teams.teamSettingsSchema, 1000),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'account/team/invitations',
    operations: {
      POST: {
        access: 'session',
        team: 'admin',
        handle: async (context) =>
          json(
            teams.createInvitation(
              context.db,
              context.user.id,
              context.actor,
              context.role,
              await body(context, teams.invitationCreateSchema, 1000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
    },
  },
  {
    pattern: 'account/team/invitations/:id',
    operations: {
      DELETE: {
        access: 'session',
        team: 'admin',
        handle: ({ db, user, role, params, now, requestId }) =>
          json(
            teams.revokeInvitation(
              db,
              user.id,
              role,
              contract.idSchema.parse(params.id),
              now
            ),
            requestId
          ),
      },
    },
  },
  {
    pattern: 'account/team/members/:userId',
    operations: {
      PATCH: {
        access: 'session',
        team: 'admin',
        handle: async (context) => {
          const memberId = contract.idSchema.parse(context.params.userId);
          const { role } = await body(context, teams.memberPatchSchema, 1000);
          return json(
            teams.changeMemberRole(
              context.db,
              context.user.id,
              context.role,
              memberId,
              role,
              context.now
            ),
            context.requestId
          );
        },
      },
      DELETE: {
        access: 'session',
        team: 'admin',
        handle: ({ db, user, role, params, now, requestId }) =>
          json(
            teams.removeMember(
              db,
              user.id,
              role,
              contract.idSchema.parse(params.userId),
              now
            ),
            requestId
          ),
      },
    },
  },
];
