import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  logger,
  logFailure,
  logPath,
  logMethod,
  type ServiceLog,
} from './logger';
import type { BackendConfig } from './config';
import { userByToken } from './auth';
import { readSessionToken } from './security';
import { consumeLimits } from './rate-limit';
import {
  authenticateToken,
  authorizeToken,
  recordTokenUse,
} from './integration-tokens';
import { ApiError, notFound } from './errors';
import { runAsActor } from './audit';
import {
  resolveWorkspace,
  roleAllows,
  type ActingWorkspace,
  type WorkspaceRole,
} from './teams';
import { allow, errorResponse, requireOrigin } from './http';
import {
  allowedMethods,
  conditional,
  matchRoute,
  type RouteAccess,
  type RouteContext,
  type RouteMethod,
  type RouteOperation,
} from './routing';
import { apiRoutes } from './routes';
import { scheduleWebhookDispatch } from './operations/webhooks';
import { secretHealth } from './secret-box';
import { recordRequest, registry, type MetricsRegistry } from './metrics';

export function createApi(
  db: DatabaseSync,
  config: BackendConfig,
  clock: () => number = Date.now,
  log: ServiceLog = logger,
  metrics: MetricsRegistry = registry
) {
  // Resume deliveries queued before a restart; retries then wake themselves.
  scheduleWebhookDispatch(db);
  reportSecretHealth(db, log);
  return async (request: Request) => {
    const requestId = randomUUID();
    const started = Date.now();
    let response: Response;
    try {
      response = await dispatch(request, requestId);
    } catch (error) {
      logFailure(log, error, request, requestId);
      response = errorResponse(error, requestId);
    }
    // Only a tagged read may be stored, and only by the caller (see `conditional`).
    if (!response.headers.has('ETag'))
      response.headers.set('Cache-Control', 'no-store');
    response.headers.set('X-Content-Type-Options', 'nosniff');
    response.headers.set('X-Request-ID', requestId);
    const durationMs = Date.now() - started;
    log.info({
      event: 'backend.request',
      requestId,
      method: logMethod(request),
      path: logPath(request),
      status: response.status,
      durationMs,
    });
    recordRequest(
      metrics,
      logMethod(request),
      logPath(request),
      response.status,
      durationMs
    );
    return response;
  };

  async function dispatch(
    request: Request,
    requestId: string
  ): Promise<Response> {
    const now = clock();
    const path = new URL(request.url).pathname
      .replace(/^\/api\/v1\/?/, '')
      .replace(/\/$/, '');
    const match = matchRoute(apiRoutes, path);
    const sessionToken = readSessionToken(request);
    const authorization = request.headers.get('authorization');
    if (authorization !== null && sessionToken)
      throw new ApiError(
        400,
        'AMBIGUOUS_CREDENTIALS',
        'Send a session cookie or a Bearer token, not both.'
      );
    const access =
      authorization !== null ? authenticateToken(db, authorization, now) : null;
    if (access) {
      const origin = request.headers.get('origin');
      if (origin !== null && origin !== config.origin)
        throw new ApiError(
          403,
          'ORIGIN_REJECTED',
          'Browser token requests must use the configured application Origin.'
        );
      authorizeToken(access, path, match, request.method);
    } else requireOrigin(request, config);
    const user = access?.user || userByToken(db, sessionToken, now);
    const operation = match?.route.operations[request.method as RouteMethod];
    const context: RouteContext = {
      db,
      config,
      request,
      requestId,
      now,
      params: match?.params ?? {},
      user,
      actor: user,
      role: 'owner',
      access,
      sessionToken,
      expectedVersion: null,
    };
    if (operation?.access === 'public')
      return conditional(match!.route, context, operation.handle);
    // Public routes answer unsupported methods before authentication.
    if (
      match &&
      Object.values(match.route.operations).every(
        (candidate) => candidate.access === 'public'
      )
    )
      allow(request, allowedMethods(match.route));
    if (!user || (!sessionToken && !access))
      throw new ApiError(
        401,
        'AUTH_REQUIRED',
        'Sign in to access this resource.'
      );
    consumeLimits(
      db,
      user.id,
      [{ scope: 'api', maximum: 120, windowMs: 60000 }],
      now
    );
    if (access) recordTokenUse(db, access.credential.id, now);
    if (!match) throw notFound();
    allow(request, allowedMethods(match.route));
    const chosen = operation!;
    // Browser sessions may act in a workspace shared with them. Personal operations
    // (sign-in security, own tokens, memberships) always act on the signed-in person.
    let workspace: ActingWorkspace = { owner: user, role: 'owner' };
    const personal =
      path.startsWith('auth/') ||
      (chosen.access === 'session' && chosen.team === 'personal');
    if (!access && sessionToken && !personal) {
      workspace = resolveWorkspace(db, user, sessionToken);
      if (workspace.role !== 'owner') authorizeMember(chosen, workspace.role);
    }
    return conditional(
      match.route,
      { ...context, user: workspace.owner, actor: user, role: workspace.role },
      (acting) => runAsActor(user.id, () => chosen.handle(acting))
    );
  }
}

/** A member may call scoped operations their role grants and session ones opened to them. */
function authorizeMember(
  operation: Extract<
    RouteOperation,
    { access: Exclude<RouteAccess, 'public'> }
  >,
  role: WorkspaceRole
) {
  const allowed =
    operation.access === 'session'
      ? operation.team === 'member' ||
        (operation.team === 'admin' && role === 'admin')
      : roleAllows(role, operation.access);
  if (!allowed)
    throw new ApiError(
      403,
      'ROLE_FORBIDDEN',
      'Your role in this workspace does not allow this action.'
    );
}

/** Say at startup when stored secrets are unprotected or cannot be read. */
function reportSecretHealth(db: DatabaseSync, log: ServiceLog) {
  try {
    const health = secretHealth(db);
    if (health.unreadable)
      log.error({
        event: 'secrets.key_missing',
        unreadable: health.unreadable,
      });
    else if (health.plain && health.encryption)
      log.warn({ event: 'secrets.unsealed', plain: health.plain });
    else if (health.plain)
      log.warn({ event: 'secrets.unencrypted', plain: health.plain });
  } catch (error) {
    log.error({
      event: 'secrets.configuration_invalid',
      message: error instanceof Error ? error.message : 'Invalid key.',
    });
  }
}
