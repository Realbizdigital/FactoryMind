import { exportAccount } from '../account-export';
import { ApiError } from '../errors';
import { json } from '../http';
import { securityPosture } from '../security-posture';
import { workspaceSnapshot } from '../workspace-snapshot';
import type { Route } from '../routing';

export const accountRoutes: Route[] = [
  {
    pattern: 'account/export',
    operations: {
      GET: {
        access: 'session',
        handle: ({ db, user, now, request }) => {
          // A top-level navigation from another site carries the SameSite=Lax cookie.
          // It cannot read the file, but must not spend the account's export budget.
          const site = request.headers.get('sec-fetch-site');
          if (site === 'cross-site' || site === 'same-site')
            throw new ApiError(
              403,
              'ORIGIN_REJECTED',
              'Start account exports from the FactoryMind application.'
            );
          return new Response(
            JSON.stringify(exportAccount(db, user, now), null, 2),
            {
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Disposition':
                  'attachment; filename="factorymind-account-export.json"',
              },
            }
          );
        },
      },
    },
  },
  {
    pattern: 'account/workspace',
    operations: {
      GET: {
        access: 'session',
        team: 'member',
        handle: ({ db, user, actor, role, now, requestId }) =>
          json(workspaceSnapshot(db, user.id, now, role, actor.id), requestId),
      },
    },
  },
  {
    pattern: 'account/security-posture',
    operations: {
      GET: {
        access: 'session',
        team: 'admin',
        handle: ({ db, user, role, now, requestId }) =>
          json(securityPosture(db, user.id, role, now), requestId),
      },
    },
  },
];
