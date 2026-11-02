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
import {
  beginMfaSetup,
  disableMfa,
  enableMfa,
  listSessions,
  mfaStatus,
  regenerateRecoveryCodes,
  revokeSession,
} from '../mfa';
import { sessionCookie } from '../security';
import { resolveWorkspace } from '../teams';
import { body, type AuthenticatedContext, type Route } from '../routing';

function signedOut(context: AuthenticatedContext) {
  const result = json({ signedOut: true }, context.requestId);
  result.headers.set(
    'Set-Cookie',
    sessionCookie('', 0, context.config.secureCookies)
  );
  // Reads may sit in the browser's private cache; a shared shop-floor terminal must not
  // keep them for the next person. Local storage holds browser-only analyses and stays.
  result.headers.set('Clear-Site-Data', '"cache"');
  return result;
}

export const authRoutes: Route[] = [
  {
    pattern: 'auth/me',
    operations: {
      GET: {
        access: 'public',
        handle: ({ db, user, sessionToken, config, requestId }) => {
          let workspace = null;
          if (user && sessionToken)
            try {
              const acting = resolveWorkspace(db, user, sessionToken);
              workspace = {
                ownerId: acting.owner.id,
                ownerName: acting.owner.name,
                role: acting.role,
              };
            } catch {
              // A revoked membership or missing second factor surfaces on the next call.
            }
          return json(
            {
              user,
              workspace,
              registrationEnabled: Boolean(config.registrationToken),
            },
            requestId
          );
        },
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
            context.now,
            context.request.headers.get('user-agent') ?? ''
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
            context.now,
            input.code
          );
          return signedOut(context);
        },
      },
    },
  },
  {
    pattern: 'auth/mfa',
    operations: {
      GET: {
        access: 'session',
        handle: ({ db, user, requestId }) =>
          json(mfaStatus(db, user.id), requestId),
      },
    },
  },
  {
    pattern: 'auth/mfa/setup',
    operations: {
      POST: {
        access: 'session',
        handle: async (context) => {
          const { password } = await body(
            context,
            contract.mfaSetupSchema,
            1000
          );
          return json(
            await beginMfaSetup(
              context.db,
              context.user,
              password,
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'auth/mfa/enable',
    operations: {
      POST: {
        access: 'session',
        handle: async (context) => {
          const { code } = await body(context, contract.mfaEnableSchema, 1000);
          return json(
            enableMfa(
              context.db,
              context.user,
              code,
              context.sessionToken,
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'auth/mfa/disable',
    operations: {
      POST: {
        access: 'session',
        handle: async (context) =>
          json(
            await disableMfa(
              context.db,
              context.user,
              await body(context, contract.mfaConfirmSchema, 1000),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'auth/mfa/recovery-codes',
    operations: {
      POST: {
        access: 'session',
        handle: async (context) =>
          json(
            await regenerateRecoveryCodes(
              context.db,
              context.user,
              await body(context, contract.mfaConfirmSchema, 1000),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'auth/sessions',
    operations: {
      GET: {
        access: 'session',
        handle: ({ db, user, sessionToken, now, requestId }) =>
          json(listSessions(db, user.id, sessionToken, now), requestId),
      },
    },
  },
  {
    pattern: 'auth/sessions/:id',
    operations: {
      DELETE: {
        access: 'session',
        handle: (context) => {
          const { current } = revokeSession(
            context.db,
            context.user.id,
            contract.idSchema.parse(context.params.id),
            context.sessionToken,
            context.now
          );
          return current
            ? signedOut(context)
            : json({ revoked: true }, context.requestId);
        },
      },
    },
  },
];
