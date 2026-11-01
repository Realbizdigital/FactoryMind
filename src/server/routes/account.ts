import { exportAccount } from '../account-export';
import { ApiError } from '../errors';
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
];
