import { exportAccount } from '../account-export';
import type { Route } from '../routing';

export const accountRoutes: Route[] = [
  {
    pattern: 'account/export',
    operations: {
      GET: {
        access: 'session',
        handle: ({ db, user, now }) =>
          new Response(JSON.stringify(exportAccount(db, user, now), null, 2), {
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Disposition':
                'attachment; filename="factorymind-account-export.json"',
            },
          }),
      },
    },
  },
];
