// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  integrationScopes,
  type IntegrationScope,
} from '@/lib/integration-contracts';
import { backendFixture } from '@/test/backend-fixtures';
import {
  allowedMethods,
  compileRoutes,
  isSessionRoute,
  matchRoute,
  routeMethods,
  type Route,
  type RouteMethod,
} from './routing';
import { apiRoutes, routeTemplate } from './routes';
import { workspaceRoles, roleAllows } from './teams';

const ok = () => new Response(null, { status: 204 });
const route = (pattern: string): Route => ({
  pattern,
  operations: { GET: { access: 'session', handle: ok } },
});

describe('route compilation', () => {
  it('rejects duplicate patterns, empty routes and unsafe segments', () => {
    expect(() => compileRoutes([route('assets'), route('assets')])).toThrow(
      'Duplicate route pattern'
    );
    expect(() =>
      compileRoutes([{ pattern: 'assets', operations: {} }])
    ).toThrow('Route without operations');
    for (const pattern of ['assets/', 'Assets', 'assets/:1d', 'a/(.*)'])
      expect(() => compileRoutes([route(pattern)]), pattern).toThrow(
        'Invalid route segment'
      );
  });

  it('extracts named parameters and prefers static routes over parameters', () => {
    const routes = compileRoutes([
      route('reports/:id'),
      route('reports/import'),
      route('assets/:assetId/telemetry'),
    ]);
    expect(matchRoute(routes, 'reports/import')?.route.pattern).toBe(
      'reports/import'
    );
    expect(matchRoute(routes, 'reports/abc')?.params).toEqual({ id: 'abc' });
    expect(matchRoute(routes, 'assets/x/telemetry')?.params).toEqual({
      assetId: 'x',
    });
    expect(matchRoute(routes, 'assets/x/y/telemetry')).toBeNull();
    expect(matchRoute(routes, 'reports')).toBeNull();
  });

  it('reports allowed methods in a stable order and identifies session-only routes', () => {
    const mixed: Route = {
      pattern: 'example',
      operations: {
        DELETE: { access: 'session', handle: ok },
        GET: { access: 'assets:read', handle: ok },
      },
    };
    expect(allowedMethods(mixed)).toEqual(['GET', 'DELETE']);
    expect(isSessionRoute(mixed)).toBe(false);
    expect(isSessionRoute(route('example'))).toBe(true);
  });
});

describe('API route table', () => {
  it('normalizes known templates and suppresses everything else', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(routeTemplate(`/api/v1/work-orders/${id}/`)).toBe(
      '/api/v1/work-orders/:id'
    );
    expect(routeTemplate('/api/v1/reports/export')).toBe(
      '/api/v1/reports/export'
    );
    expect(routeTemplate('/api/v1/secret-value')).toBeNull();
    expect(routeTemplate('/api/health')).toBeNull();
  });

  it('uses only declared scopes and keeps account management session-only', () => {
    const used = new Set<string>();
    for (const value of apiRoutes)
      for (const operation of Object.values(value.operations)) {
        if (operation.access === 'public' || operation.access === 'session')
          expect(value.pattern).toMatch(/^(?:auth|account)\//);
        else {
          expect(integrationScopes).toContain(operation.access);
          used.add(operation.access);
        }
      }
    expect([...used].sort()).toEqual([...integrationScopes].sort());
  });

  it('matches the published OpenAPI document operation for operation', () => {
    const document = JSON.parse(readFileSync('docs/openapi.json', 'utf8'));
    const implemented = new Set<string>();
    for (const value of apiRoutes)
      for (const method of allowedMethods(value))
        implemented.add(
          method.toLowerCase() +
            ' /api/v1/' +
            value.pattern.replace(/:([A-Za-z]+)/g, '{$1}')
        );
    const documented = new Set<string>();
    for (const [path, item] of Object.entries(document.paths))
      if (path.startsWith('/api/v1/'))
        for (const method of Object.keys(item as object))
          if (routeMethods.includes(method.toUpperCase() as never))
            documented.add(method + ' ' + path);
    expect([...documented].sort()).toEqual([...implemented].sort());
  });

  it('publishes each operation scope and the full token scope list in OpenAPI', () => {
    const document = JSON.parse(readFileSync('docs/openapi.json', 'utf8'));
    for (const value of apiRoutes)
      for (const method of allowedMethods(value)) {
        const access = value.operations[method]!.access;
        const operation =
          document.paths[
            '/api/v1/' + value.pattern.replace(/:([A-Za-z]+)/g, '{$1}')
          ][method.toLowerCase()];
        const tokenAllowed = access !== 'public' && access !== 'session';
        expect(operation['x-required-scope'], value.pattern).toBe(
          tokenAllowed ? access : undefined
        );
        expect(
          JSON.stringify(operation.security ?? []).includes('integrationToken'),
          `${method} ${value.pattern} token security`
        ).toBe(tokenAllowed);
      }
    for (const schema of ['TokenCreate', 'TokenMetadata'])
      expect(
        document.components.schemas[schema].properties.scopes.items.enum
      ).toEqual([...integrationScopes]);
  });

  it('documents who in a shared workspace may call each operation', () => {
    const document = JSON.parse(readFileSync('docs/openapi.json', 'utf8'));
    const shared: string[] = [];
    for (const value of apiRoutes)
      for (const method of allowedMethods(value)) {
        const declared = value.operations[method]!;
        const operation =
          document.paths[
            '/api/v1/' + value.pattern.replace(/:([A-Za-z]+)/g, '{$1}')
          ][method.toLowerCase()];
        if (declared.access === 'public') continue;
        if (declared.access === 'session') {
          const team = value.pattern.startsWith('auth/')
            ? 'personal'
            : (declared.team ?? 'owner');
          expect(operation['x-workspace-access'], value.pattern).toBe(team);
          if (team === 'member' || team === 'admin')
            shared.push(`${method} ${value.pattern} (${team})`);
        } else
          expect(operation['x-workspace-roles'], value.pattern).toEqual(
            workspaceRoles.filter((role) =>
              roleAllows(role, declared.access as IntegrationScope)
            )
          );
      }
    // Session operations open to members are a deliberate, reviewed list.
    expect(shared.sort()).toEqual([
      'DELETE account/team/invitations/:id (admin)',
      'DELETE account/team/members/:userId (admin)',
      'GET account/security-posture (admin)',
      'GET account/team (admin)',
      'GET account/workspace (member)',
      'PATCH account/team/members/:userId (admin)',
      'POST account/team/invitations (admin)',
    ]);
  });

  it('documents conditional requests exactly where the routing layer applies them', () => {
    const document = JSON.parse(readFileSync('docs/openapi.json', 'utf8'));
    const component = (reference: string) =>
      reference
        .replace('#/components/', '')
        .split('/')
        .reduce((node, key) => node[key], document.components);
    for (const value of apiRoutes)
      for (const method of allowedMethods(value)) {
        const label = `${method} ${value.pattern}`;
        const operation =
          document.paths[
            '/api/v1/' + value.pattern.replace(/:([A-Za-z]+)/g, '{$1}')
          ][method.toLowerCase()];
        const parameters = (operation.parameters ?? []).map(
          (parameter: { $ref?: string }) => parameter.$ref
        );
        const headers = operation.responses['200']?.headers ?? {};
        // File downloads are never stored, so they carry no validators.
        const download = Object.hasOwn(headers, 'Content-Disposition');
        const read = method === 'GET' && !download;
        expect(
          parameters.includes('#/components/parameters/IfNoneMatch'),
          label
        ).toBe(read);
        expect(operation.responses['304']?.$ref, label).toBe(
          read ? '#/components/responses/NotModified' : undefined
        );
        // Beside the validators a read may carry its own headers, such as a stream cursor.
        expect(
          Object.keys(headers).filter((name) =>
            ['ETag', 'Cache-Control', 'Vary'].includes(name)
          ),
          label
        ).toEqual(
          read
            ? ['ETag', 'Cache-Control', 'Vary']
            : download
              ? ['Cache-Control']
              : []
        );
        if (download)
          expect(headers['Cache-Control'].$ref, label).toBe(
            '#/components/headers/NoStore'
          );
        const conditional =
          Boolean(value.versioned) &&
          (method === 'PATCH' || method === 'DELETE');
        // Records read as version 0 until first saved also take W/"v0".
        expect(
          parameters.filter((reference: string | undefined) =>
            reference?.startsWith('#/components/parameters/IfMatch')
          ),
          label
        ).toEqual(
          conditional
            ? [
                value.versioned === 'from-zero'
                  ? '#/components/parameters/IfMatchFromZero'
                  : '#/components/parameters/IfMatch',
              ]
            : []
        );
        expect(operation.responses['412']?.$ref, label).toBe(
          conditional ? '#/components/responses/PreconditionFailed' : undefined
        );
        const schema = operation.requestBody
          ? component(
              operation.requestBody.content['application/json'].schema.$ref ??
                ''
            )
          : undefined;
        if (conditional) {
          // If-Match may stand in for the body version, and for a DELETE's whole body.
          expect(schema.properties.version.minimum, label).toBe(
            value.versioned === 'from-zero' ? 0 : 1
          );
          expect(schema.required, label).not.toContain('version');
          expect(operation.requestBody.required, label).toBe(
            method === 'PATCH'
          );
        } else if (method === 'PATCH' || method === 'DELETE')
          // A version here would be an optimistic check the route table does not mark.
          expect(schema?.properties?.version, label).toBeUndefined();
      }
  });

  it('names in the endpoint matrix the scopes a token needs, and session-only operations', () => {
    const reference = readFileSync('docs/API.md', 'utf8');
    const document = JSON.parse(readFileSync('docs/openapi.json', 'utf8'));
    const start = reference.indexOf('## Endpoint matrix');
    const rows = reference
      .slice(start, reference.indexOf('\n## ', start))
      .split('\n')
      .filter((line) => /^\| [A-Z]/.test(line) && !line.startsWith('| Method'))
      .map((line) =>
        line
          .split('|')
          .slice(1, -1)
          .map((cell) => cell.trim())
      );
    expect(rows.length).toBeGreaterThan(100);
    for (const [methods, path, auth, input] of rows) {
      const label = `${methods} ${path}`;
      const declared = apiRoutes.find(
        (value) => '/' + value.pattern.replace(/:([A-Za-z]+)/g, '{$1}') === path
      );
      const accesses = methods
        .split('/')
        .map((method) => declared?.operations[method as RouteMethod]?.access);
      expect(accesses, label).not.toContain(undefined);
      if (accesses.every((access) => access === 'public')) continue;
      if (accesses.every((access) => access === 'session'))
        expect(auth, label).toMatch(/^Session\b/);
      else
        expect(auth, label).toBe(
          accesses
            .filter((access, index) => access !== accesses[index - 1])
            .join(' / ')
        );
      // Scopes a token needs beyond the operation's own are named beside its input.
      for (const method of methods.split('/'))
        for (const scope of document.paths['/api/v1' + path][
          method.toLowerCase()
        ]['x-additional-scopes'] ?? [])
          expect(input, label).toContain(scope);
    }
    // Every operation of every route has exactly one row, so none escapes the checks above.
    const listed = rows.flatMap(([methods, path]) =>
      methods.split('/').map((method) => `${method} ${path}`)
    );
    const operations = apiRoutes.flatMap((value) =>
      Object.keys(value.operations).map(
        (method) =>
          `${method} /${value.pattern.replace(/:([A-Za-z]+)/g, '{$1}')}`
      )
    );
    expect([...listed].sort()).toEqual([...operations].sort());
  });

  it('lists every route in an API reference table', () => {
    const rows = readFileSync('docs/API.md', 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('|'));
    for (const value of apiRoutes) {
      const path = '/' + value.pattern.replace(/:([A-Za-z]+)/g, '{$1}');
      expect(
        rows.some((row) => row.split('|').some((cell) => cell.trim() === path)),
        path
      ).toBe(true);
    }
  });
});

describe('dispatch through the route table', () => {
  let fixture: Awaited<ReturnType<typeof backendFixture>>;
  beforeEach(async () => {
    fixture = await backendFixture();
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => {
    fixture.db.close();
    vi.restoreAllMocks();
  });

  it('answers unsupported methods on public routes before authentication', async () => {
    const response = await fixture.request('/auth/login', {
      cookie: '',
      method: 'GET',
    });
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('POST');
  });

  it('requires authentication before revealing private route methods', async () => {
    const response = await fixture.request('/assets', {
      cookie: '',
      method: 'DELETE',
      body: {},
    });
    expect(response.status).toBe(401);
  });

  it('answers 405 to a scoped token using an unsupported method on a known route', async () => {
    const minted = await fixture.request('/auth/tokens', {
      method: 'POST',
      body: {
        name: 'Reader',
        password: 'Test-only-password-2026',
        scopes: ['assets:read'],
        expiresInDays: 1,
      },
    });
    const secret = (await minted.json()).data.secret;
    const response = await fixture.request('/assets', {
      cookie: '',
      origin: '',
      method: 'DELETE',
      body: {},
      headers: { Authorization: 'Bearer ' + secret },
    });
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('GET, POST');
    const unknown = await fixture.request('/not-a-route', {
      cookie: '',
      origin: '',
      headers: { Authorization: 'Bearer ' + secret },
    });
    expect(unknown.status).toBe(403);
  });
  it('applies asset binding before answering unsupported methods', async () => {
    const own = await (
      await fixture.request('/assets', {
        method: 'POST',
        body: { name: 'Own', equipmentType: 'Motor' },
      })
    ).json();
    const other = await (
      await fixture.request('/assets', {
        method: 'POST',
        body: { name: 'Other', equipmentType: 'Motor' },
      })
    ).json();
    const minted = await fixture.request('/auth/tokens', {
      method: 'POST',
      body: {
        name: 'Collector',
        password: 'Test-only-password-2026',
        scopes: ['assets:read', 'telemetry:write'],
        expiresInDays: 1,
        assetId: own.data.id,
      },
    });
    const secret = (await minted.json()).data.secret;
    const as = (path: string) =>
      fixture.request(path, {
        cookie: '',
        origin: '',
        method: 'DELETE',
        body: {},
        headers: { Authorization: 'Bearer ' + secret },
      });
    expect((await as('/assets/' + other.data.id)).status).toBe(404);
    expect((await as('/work-orders')).status).toBe(404);
    const ownAsset = await as('/assets/' + own.data.id);
    expect(ownAsset.status).toBe(405);
    expect(ownAsset.headers.get('Allow')).toBe('GET, PATCH');
  });
});
