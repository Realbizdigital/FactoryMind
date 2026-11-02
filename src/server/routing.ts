import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import type { IntegrationScope } from '@/lib/integration-contracts';
import type { BackendConfig } from './config';
import type { User } from './auth';
import type { TokenAccess } from './integration-tokens';
import { roleAllows, type ActingRole } from './teams';
import { query, readJson } from './http';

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
