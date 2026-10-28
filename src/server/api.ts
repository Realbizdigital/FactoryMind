import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { historyCsv } from '@/lib/analysis-history';
import { calculatePlan, planSchema } from '@/lib/capacity-plan';
import type { BackendConfig } from './config';
import { login, register, userByToken, logout, changePassword } from './auth';
import { readSessionToken, sessionCookie } from './security';
import { consumeLimits, analysisUsage } from './rate-limit';
import { ApiError, notFound } from './errors';
import * as contract from './contracts';
import * as reports from './reports';
import * as operations from './operations';
import { executeAi } from './ai-api';
import {
  allow,
  errorResponse,
  json,
  query,
  readJson,
  requireOrigin,
} from './http';
export function createApi(
  db: DatabaseSync,
  config: BackendConfig,
  clock: () => number = Date.now
) {
  return async (request: Request) => {
    const requestId = randomUUID();
    const started = Date.now();
    let response: Response;
    try {
      response = await dispatch(request, requestId);
    } catch (error) {
      response = errorResponse(error, requestId);
    }
    response.headers.set('Cache-Control', 'no-store');
    response.headers.set('X-Content-Type-Options', 'nosniff');
    response.headers.set('X-Request-ID', requestId);
    console.info(
      JSON.stringify({
        event: 'backend.request',
        requestId,
        method: request.method,
        path: new URL(request.url).pathname,
        status: response.status,
        durationMs: Date.now() - started,
      })
    );
    return response;
  };
  async function dispatch(
    request: Request,
    requestId: string
  ): Promise<Response> {
    requireOrigin(request, config);
    const now = clock();
    const path = new URL(request.url).pathname
      .replace(/^\/api\/v1\/?/, '')
      .replace(/\/$/, '');
    const token = readSessionToken(request);
    const user = userByToken(db, token, now);
    if (path === 'auth/me') {
      allow(request, ['GET']);
      return json(
        { user, registrationEnabled: Boolean(config.registrationToken) },
        requestId
      );
    }
    if (path === 'auth/register') {
      allow(request, ['POST']);
      const input = contract.registerSchema.parse(
        await readJson(request, 8000)
      );
      return json(
        { user: await register(db, config, input, now) },
        requestId,
        201
      );
    }
    if (path === 'auth/login') {
      allow(request, ['POST']);
      const input = contract.loginSchema.parse(await readJson(request, 8000));
      const session = await login(db, config, input, now);
      const result = json({ user: session.user }, requestId);
      result.headers.set(
        'Set-Cookie',
        sessionCookie(
          session.token,
          config.sessionHours * 3600,
          config.secureCookies
        )
      );
      return result;
    }
    if (!user || !token)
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
    if (path === 'auth/logout' || path === 'auth/logout-all') {
      allow(request, ['POST']);
      logout(db, user, token, path === 'auth/logout-all', now);
      const result = json({ signedOut: true }, requestId);
      result.headers.set(
        'Set-Cookie',
        sessionCookie('', 0, config.secureCookies)
      );
      return result;
    }
    if (path === 'auth/password') {
      allow(request, ['POST']);
      const input = contract.passwordChangeSchema.parse(
        await readJson(request, 8000)
      );
      await changePassword(
        db,
        user,
        input.currentPassword,
        input.newPassword,
        now
      );
      const result = json({ signedOut: true }, requestId);
      result.headers.set(
        'Set-Cookie',
        sessionCookie('', 0, config.secureCookies)
      );
      return result;
    }
    if (path === 'usage') {
      allow(request, ['GET']);
      return json(
        analysisUsage(db, user.id, config.dailyAiLimit, now),
        requestId
      );
    }
    if (path === 'summary') {
      allow(request, ['GET']);
      return json(operations.dashboardSummary(db, user.id, now), requestId);
    }
    if (path === 'audit') {
      allow(request, ['GET']);
      const filters = contract.paginationSchema.parse(query(request));
      return json(
        operations.listAudit(db, user.id, filters.limit, filters.offset),
        requestId
      );
    }
    if (path === 'reports/import') {
      allow(request, ['POST']);
      const input = contract.importSchema.parse(
        await readJson(request, 900000)
      );
      return json(
        reports.importReports(db, user.id, input.records, now),
        requestId
      );
    }
    if (path === 'reports/export') {
      allow(request, ['GET']);
      const filters = contract.reportFiltersSchema.parse(query(request));
      const page = reports.listReports(db, user.id, filters, true);
      return new Response('\uFEFF' + historyCsv(page.items), {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition':
            'attachment; filename="factorymind-server-reports.csv"',
        },
      });
    }
    if (path === 'reports') {
      allow(request, ['GET', 'POST']);
      if (request.method === 'GET')
        return json(
          reports.listReports(
            db,
            user.id,
            contract.reportFiltersSchema.parse(query(request))
          ),
          requestId
        );
      const result = reports.createReport(
        db,
        user.id,
        contract.reportCreateSchema.parse(await readJson(request, 12000)),
        now
      );
      return json(result.report, requestId, result.created ? 201 : 200);
    }
    const reportMatch = /^reports\/([^/]+)$/.exec(path);
    if (reportMatch) {
      const id = contract.idSchema.parse(reportMatch[1]);
      allow(request, ['GET', 'PATCH', 'DELETE']);
      if (request.method === 'GET')
        return json(reports.getReport(db, user.id, id), requestId);
      if (request.method === 'PATCH')
        return json(
          reports.patchReport(
            db,
            user.id,
            id,
            contract.reportPatchSchema.parse(await readJson(request, 12000)),
            now
          ),
          requestId
        );
      const input = contract.versionSchema.parse(await readJson(request, 1000));
      reports.deleteReport(db, user.id, id, input.version, now);
      return new Response(null, { status: 204 });
    }
    if (path === 'assets') {
      allow(request, ['GET', 'POST']);
      if (request.method === 'GET') {
        const filters = contract.paginationSchema.parse(query(request));
        return json(
          operations.listAssets(db, user.id, filters.limit, filters.offset),
          requestId
        );
      }
      return json(
        operations.createAsset(
          db,
          user.id,
          contract.assetSchema.parse(await readJson(request, 8000)),
          now
        ),
        requestId,
        201
      );
    }
    const telemetryMatch = /^assets\/([^/]+)\/telemetry$/.exec(path);
    if (telemetryMatch) {
      const id = contract.idSchema.parse(telemetryMatch[1]);
      allow(request, ['GET', 'POST']);
      if (request.method === 'GET')
        return json(
          operations.listTelemetry(
            db,
            user.id,
            id,
            contract.telemetryFiltersSchema.parse(query(request))
          ),
          requestId
        );
      return json(
        operations.ingestTelemetry(
          db,
          user.id,
          id,
          contract.telemetrySchema.parse(await readJson(request, 256000)),
          now
        ),
        requestId,
        201
      );
    }
    const assetMatch = /^assets\/([^/]+)$/.exec(path);
    if (assetMatch) {
      const id = contract.idSchema.parse(assetMatch[1]);
      allow(request, ['GET', 'PATCH']);
      if (request.method === 'GET')
        return json(operations.getAsset(db, user.id, id), requestId);
      return json(
        operations.patchAsset(
          db,
          user.id,
          id,
          contract.assetPatchSchema.parse(await readJson(request, 8000)),
          now
        ),
        requestId
      );
    }
    if (path === 'work-orders') {
      allow(request, ['GET', 'POST']);
      if (request.method === 'GET') {
        const filters = contract.orderFiltersSchema.parse(query(request));
        return json(
          operations.listOrders(
            db,
            user.id,
            filters.limit,
            filters.offset,
            filters.status
          ),
          requestId
        );
      }
      return json(
        operations.createOrder(
          db,
          user.id,
          contract.orderSchema.parse(await readJson(request, 12000)),
          now
        ),
        requestId,
        201
      );
    }
    const orderMatch = /^work-orders\/([^/]+)$/.exec(path);
    if (orderMatch) {
      const id = contract.idSchema.parse(orderMatch[1]);
      allow(request, ['GET', 'PATCH']);
      if (request.method === 'GET')
        return json(operations.getOrder(db, user.id, id), requestId);
      return json(
        operations.patchOrder(
          db,
          user.id,
          id,
          contract.orderPatchSchema.parse(await readJson(request, 12000)),
          now
        ),
        requestId
      );
    }
    if (path === 'planning/calculate') {
      allow(request, ['POST']);
      return json(
        calculatePlan(planSchema.parse(await readJson(request, 8000))),
        requestId
      );
    }
    const analysisMatch = /^analysis\/(fault|optimization|live)$/.exec(path);
    if (analysisMatch) {
      allow(request, ['POST']);
      return json(
        await executeAi(
          db,
          user.id,
          analysisMatch[1],
          await readJson(request, 600000),
          config.dailyAiLimit,
          now
        ),
        requestId
      );
    }
    throw notFound();
  }
}
