import { tokenCreateSchema } from '@/lib/integration-contracts';
import { changePassword, login, logout, register } from '../auth';
import * as contract from '../contracts';
import { json } from '../http';
import {
  createToken,
  listTokens,
  revokeAllTokens,
  revokeToken,
} from '../integration-tokens';
import { sessionCookie } from '../security';
import { body, type AuthenticatedContext, type Route } from '../routing';

function signedOut(context: AuthenticatedContext) {
  const result = json({ signedOut: true }, context.requestId);
  result.headers.set(
    'Set-Cookie',
    sessionCookie('', 0, context.config.secureCookies)
  );
  return result;
}

export const authRoutes: Route[] = [
  {
    pattern: 'auth/me',
    operations: {
      GET: {
        access: 'public',
        handle: ({ user, config, requestId }) =>
          json(
            { user, registrationEnabled: Boolean(config.registrationToken) },
            requestId
          ),
      },
    },
  },
  {
    pattern: 'auth/register',
    operations: {
      POST: {
        access: 'public',
        handle: async (context) => {
          const input = await body(context, contract.registerSchema, 8000);
          return json(
            {
              user: await register(
                context.db,
                context.config,
                input,
                context.now
              ),
            },
            context.requestId,
            201
          );
        },
      },
    },
  },
  {
    pattern: 'auth/login',
    operations: {
      POST: {
        access: 'public',
        handle: async (context) => {
          const input = await body(context, contract.loginSchema, 8000);
          const session = await login(
            context.db,
            context.config,
            input,
            context.now
          );
          const result = json({ user: session.user }, context.requestId);
          result.headers.set(
            'Set-Cookie',
            sessionCookie(
              session.token,
              context.config.sessionHours * 3600,
              context.config.secureCookies
            )
          );
          return result;
        },
      },
    },
  },
  {
    pattern: 'auth/tokens',
    operations: {
      GET: {
        access: 'session',
        handle: ({ db, user, requestId }) =>
          json({ items: listTokens(db, user.id) }, requestId),
      },
      POST: {
        access: 'session',
        handle: async (context) =>
          json(
            await createToken(
              context.db,
              context.user,
              await body(context, tokenCreateSchema, 8000),
              context.now
            ),
            context.requestId,
            201
          ),
      },
      DELETE: {
        access: 'session',
        handle: ({ db, user, now, requestId }) =>
          json(revokeAllTokens(db, user.id, now), requestId),
      },
    },
  },
  {
    pattern: 'auth/tokens/:id',
    operations: {
      DELETE: {
        access: 'session',
        handle: ({ db, user, now, params, requestId }) =>
          json(
            revokeToken(db, user.id, contract.idSchema.parse(params.id), now),
            requestId
          ),
      },
    },
  },
  ...(['logout', 'logout-all'] as const).map((name): Route => ({
    pattern: 'auth/' + name,
    operations: {
      POST: {
        access: 'session',
        handle: (context) => {
          logout(
            context.db,
            context.user,
            context.sessionToken!,
            name === 'logout-all',
            context.now
          );
          return signedOut(context);
        },
      },
    },
  })),
  {
    pattern: 'auth/password',
    operations: {
      POST: {
        access: 'session',
        handle: async (context) => {
          const input = await body(
            context,
            contract.passwordChangeSchema,
            8000
          );
          await changePassword(
            context.db,
            context.user,
            input.currentPassword,
            input.newPassword,
            context.now
          );
          return signedOut(context);
        },
      },
    },
  },
];
