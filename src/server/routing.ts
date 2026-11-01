import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import type { IntegrationScope } from '@/lib/integration-contracts';
import type { BackendConfig } from './config';
import type { User } from './auth';
import type { TokenAccess } from './integration-tokens';
import type { ActingRole } from './teams';
import { ApiError } from './errors';
import { entityTag, notModified, query, readJson } from './http';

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
};
export type AuthenticatedContext = RouteContext & { user: User; actor: User };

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
 * Run an operation under the HTTP conditional request rules (RFC 9110 section 13). A
 * successful GET carries a strong ETag and answers 304 Not Modified, without a body, when
 * If-None-Match already names it. The operation still runs first, so access checks and
 * not-found answers come before any precondition.
 */
export async function conditional<C extends RouteContext>(
  context: C,
  run: (context: C) => Response | Promise<Response>
): Promise<Response> {
  const { request } = context;
  const ifNoneMatch = request.headers.get('if-none-match');
  if (request.method !== 'GET') {
    if (ifNoneMatch !== null)
      throw new ApiError(
        400,
        'INVALID_PRECONDITION',
        'If-None-Match applies to GET requests only.'
      );
    return run(context);
  }
  const response = await run(context);
  if (response.status !== 200) return response;
  const tag = await entityTag(response);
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

export async function body<T extends z.ZodType>(
  context: RouteContext,
  schema: T,
  maximum: number
): Promise<z.infer<T>> {
  return schema.parse(await readJson(context.request, maximum));
}

export function search<T extends z.ZodType>(
  context: RouteContext,
  schema: T
): z.infer<T> {
  return schema.parse(query(context.request));
}
