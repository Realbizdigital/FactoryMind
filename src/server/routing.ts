import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import type { IntegrationScope } from '@/lib/integration-contracts';
import type { BackendConfig } from './config';
import type { User } from './auth';
import type { TokenAccess } from './integration-tokens';
import { roleAllows, type ActingRole } from './teams';
import { ApiError } from './errors';
import {
  entityTag,
  ifMatchVersion,
  notModified,
  query,
  readJson,
  readOptionalJson,
} from './http';

export const routeMethods = ['GET', 'POST', 'PATCH', 'DELETE'] as const;
export type RouteMethod = (typeof routeMethods)[number];

/**
 * Who may call an operation:
 * - `public`: anyone, before authentication (sign-in and registration).
 * - `session`: a signed-in browser session only; integration tokens are refused.
 * - an integration scope: a browser session, or a Bearer token holding that scope.
 */
export type RouteAccess = 'public' | 'session' | IntegrationScope;

export type RouteContext = {
  db: DatabaseSync;
  config: BackendConfig;
  request: Request;
  requestId: string;
  now: number;
  params: Record<string, string>;
  /** The workspace owner whose records the request reads and writes. */
  user: User | null;
  /** The signed-in person. Differs from `user` while acting in a shared workspace. */
  actor: User | null;
  /** The actor's role in the workspace; `owner` in their own. */
  role: ActingRole;
  access: TokenAccess | null;
  sessionToken: string | undefined;
  /** The version If-Match requires of a versioned record; null without If-Match. */
  expectedVersion: number | null;
};
export type AuthenticatedContext = RouteContext & { user: User; actor: User };

/**
 * Who a per-caller budget counts against: the API token used, or the signed-in person in
 * whichever workspace they act, so members never spend the owner's budgets or each other's.
 */
export const callerOf = (context: AuthenticatedContext) =>
  context.access?.credential.id ?? context.actor.id;

/** Whether the caller's token scopes, or their role in the workspace, grant `scope`. */
export function callerMay(
  context: AuthenticatedContext,
  scope: IntegrationScope
) {
  return context.access
    ? context.access.credential.scopes.includes(scope)
    : roleAllows(context.role, scope);
}

/**
 * Who in a shared workspace may call a browser-session operation (default `owner`):
 * - `personal`: concerns the signed-in person (password, tokens, memberships) and always
 *   acts on their own account, whatever workspace is selected.
 * - `member`: any member; `admin`: the owner or admins; `owner`: the owner only.
 * Operations with an integration scope are allowed when the member's role grants it.
 */
export type TeamAccess = 'personal' | 'member' | 'admin' | 'owner';

export type RouteOperation =
  | {
      access: 'public';
      handle: (context: RouteContext) => Response | Promise<Response>;
    }
  | {
      access: Exclude<RouteAccess, 'public'>;
      team?: TeamAccess;
      handle: (context: AuthenticatedContext) => Response | Promise<Response>;
    };

export type Route = {
  /** Path below /api/v1 using `:name` segments, for example `assets/:id`. */
  pattern: string;
  /**
   * The record keeps an optimistic-concurrency `version`. Its PATCH and DELETE accept
   * `If-Match: W/"v<version>"` in place of the body's version, and a stale one fails
   * with 412 PRECONDITION_FAILED instead of 409 VERSION_CONFLICT. `from-zero` marks a
   * record every parent has, such as an asset's isolation procedure: it reads as version 0
   * until first saved, so `W/"v0"` is the tag of the unsaved record.
   */
  versioned?: true | 'from-zero';
  operations: Partial<Record<RouteMethod, RouteOperation>>;
};

export type CompiledRoute = Route & { expression: RegExp; names: string[] };

export function compileRoutes(routes: Route[]): CompiledRoute[] {
  const seen = new Set<string>();
  return routes.map((route) => {
    if (seen.has(route.pattern))
      throw new Error(`Duplicate route pattern: ${route.pattern}`);
    seen.add(route.pattern);
    if (!Object.keys(route.operations).length)
      throw new Error(`Route without operations: ${route.pattern}`);
    const names: string[] = [];
    const source = route.pattern
      .split('/')
      .map((segment) => {
        if (!/^(?::[a-z][A-Za-z]*|[a-z0-9-]+)$/.test(segment))
          throw new Error(`Invalid route segment: ${route.pattern}`);
        if (!segment.startsWith(':')) return segment;
        names.push(segment.slice(1));
        return '([^/]+)';
      })
      .join('/');
    return { ...route, expression: new RegExp(`^${source}$`), names };
  });
}

export type RouteMatch = {
  route: CompiledRoute;
  params: Record<string, string>;
};

/** Static routes win over parameterized routes so `reports/import` never becomes `reports/:id`. */
export function matchRoute(
  routes: CompiledRoute[],
  path: string
): RouteMatch | null {
  let fallback: RouteMatch | null = null;
  for (const route of routes) {
    const match = route.expression.exec(path);
    if (!match) continue;
    const params = Object.fromEntries(
      route.names.map((name, index) => [name, match[index + 1]])
    );
    if (!route.names.length) return { route, params };
    fallback ??= { route, params };
  }
  return fallback;
}

export function allowedMethods(route: Route) {
  return routeMethods.filter((method) => route.operations[method]);
}

/** True when no operation on the route can be reached with an integration token. */
export function isSessionRoute(route: Route) {
  return Object.values(route.operations).every(
    (operation) =>
      operation.access === 'public' || operation.access === 'session'
  );
}

/** A successful read may be kept by the caller's own cache, revalidated on every use. */
const REVALIDATE = {
  'Cache-Control': 'private, no-cache',
  // The answer depends on who asks: the session cookie or the integration token.
  Vary: 'Authorization, Cookie',
};

/**
 * Whether a response is a file download. Browsers open downloads as plain links, so a
 * shared terminal would keep them, the whole account export included, in its HTTP cache
 * until sign-out: they stay no-store, without validators.
 */
const isDownload = (response: Response) =>
  /^\s*attachment\b/i.test(response.headers.get('Content-Disposition') ?? '');

/**
 * Run an operation under the HTTP conditional request rules (RFC 9110 section 13):
 * - A successful GET other than a download carries a strong ETag and answers 304 Not
 *   Modified, without a body, when If-None-Match already names it.
 * - PATCH and DELETE of a versioned record take its version from If-Match (see `body`)
 *   and fail with 412 when it is stale.
 * The operation still runs, so access checks and not-found answers come before any
 * precondition, and a tag never reveals whether another account's record changed.
 */
export async function conditional<C extends RouteContext>(
  route: Route,
  context: C,
  run: (context: C) => Response | Promise<Response>
): Promise<Response> {
  const { request } = context;
  const ifNoneMatch = request.headers.get('if-none-match');
  const ifMatch = request.headers.get('if-match');
  if (ifNoneMatch !== null && request.method !== 'GET')
    throw invalidPrecondition('If-None-Match applies to GET requests only.');
  if (ifMatch === null)
    return request.method === 'GET'
      ? revalidate(request, await run(context))
      : run(context);
  if (!route.versioned || !['PATCH', 'DELETE'].includes(request.method))
    throw invalidPrecondition(
      'If-Match applies to PATCH and DELETE of versioned records only.'
    );
  const expectedVersion = ifMatchVersion(
    ifMatch,
    route.versioned === 'from-zero' ? 0 : 1
  );
  try {
    return await run({ ...context, expectedVersion });
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== 'VERSION_CONFLICT')
      throw error;
    const failed = new ApiError(412, 'PRECONDITION_FAILED', error.message);
    failed.details = error.details;
    throw failed;
  }
}

async function revalidate(request: Request, response: Response) {
  if (response.status !== 200 || isDownload(response)) return response;
  const tag = await entityTag(response);
  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch !== null && notModified(ifNoneMatch, tag))
    return new Response(null, {
      status: 304,
      headers: { ETag: tag, ...REVALIDATE },
    });
  response.headers.set('ETag', tag);
  for (const [name, value] of Object.entries(REVALIDATE))
    response.headers.set(name, value);
  return response;
}

const invalidPrecondition = (message: string) =>
  new ApiError(400, 'INVALID_PRECONDITION', message);

/**
 * Parse a JSON body. Under If-Match the body is optional and its version comes from the
 * tag; a version in the body as well must name the same one.
 */
export async function body<T extends z.ZodType>(
  context: RouteContext,
  schema: T,
  maximum: number
): Promise<z.infer<T>> {
  const expected = context.expectedVersion;
  if (expected === null)
    return schema.parse(await readJson(context.request, maximum));
  const input = (await readOptionalJson(context.request, maximum)) ?? {};
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return schema.parse(input);
  if ('version' in input && input.version !== expected)
    throw new ApiError(
      400,
      'PRECONDITION_MISMATCH',
      'If-Match and the body name different versions. Send one, or the same in both.'
    );
  return schema.parse({ ...input, version: expected });
}

export function search<T extends z.ZodType>(
  context: RouteContext,
  schema: T
): z.infer<T> {
  return schema.parse(query(context.request));
}
