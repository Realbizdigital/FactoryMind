import { historyCsv } from '@/lib/analysis-history';
import type { IntegrationScope } from '@/lib/integration-contracts';
import * as contract from '../contracts';
import { ApiError } from '../errors';
import { json } from '../http';
import { maintenanceScorecard } from '../operations/scorecard';
import * as reports from '../reports';
import { body, callerOf, search, type Route } from '../routing';

/**
 * Beyond work orders, the scorecard reads the stock ledger and production runs, so a token
 * needs those scopes too. Every workspace role holds all three.
 */
const SCORECARD_SCOPES: IntegrationScope[] = [
  'inventory:read',
  'production:read',
];

export const reportRoutes: Route[] = [
  {
    pattern: 'reports/import',
    operations: {
      POST: {
        access: 'reports:write',
        handle: async (context) => {
          const input = await body(context, contract.importSchema, 900000);
          return json(
            reports.importReports(
              context.db,
              context.user.id,
              input.records,
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'reports/export',
    operations: {
      GET: {
        access: 'reports:read',
        handle: (context) => {
          const filters = search(context, contract.reportFiltersSchema);
          const page = reports.listReports(
            context.db,
            context.user.id,
            filters,
            true
          );
          return new Response('﻿' + historyCsv(page.items), {
            headers: {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition':
                'attachment; filename="factorymind-server-reports.csv"',
            },
          });
        },
      },
    },
  },
  {
    pattern: 'reports/scorecard',
    operations: {
      GET: {
        access: 'work-orders:read',
        handle: (context) => {
          const missing = SCORECARD_SCOPES.filter(
            (scope) =>
              context.access &&
              !context.access.credential.scopes.includes(scope)
          );
          if (missing.length)
            throw new ApiError(
              403,
              'INSUFFICIENT_SCOPE',
              `The scorecard also needs the ${missing.join(' and ')} scope${missing.length > 1 ? 's' : ''}.`
            );
          return json(
            maintenanceScorecard(
              context.db,
              context.user.id,
              callerOf(context),
              search(context, contract.scorecardFiltersSchema),
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'reports',
    operations: {
      GET: {
        access: 'reports:read',
        handle: (context) =>
          json(
            reports.listReports(
              context.db,
              context.user.id,
              search(context, contract.reportFiltersSchema)
            ),
            context.requestId
          ),
      },
      POST: {
        access: 'reports:write',
        handle: async (context) => {
          const result = reports.createReport(
            context.db,
            context.user.id,
            await body(context, contract.reportCreateSchema, 12000),
            context.now
          );
          return json(
            result.report,
            context.requestId,
            result.created ? 201 : 200
          );
        },
      },
    },
  },
  {
    pattern: 'reports/:id',
    versioned: true,
    operations: {
      GET: {
        access: 'reports:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            reports.getReport(db, user.id, contract.idSchema.parse(params.id)),
            requestId
          ),
      },
      PATCH: {
        access: 'reports:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            reports.patchReport(
              context.db,
              context.user.id,
              id,
              await body(context, contract.reportPatchSchema, 12000),
              context.now
            ),
            context.requestId
          );
        },
      },
      DELETE: {
        access: 'reports:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          const input = await body(context, contract.versionSchema, 1000);
          reports.deleteReport(
            context.db,
            context.user.id,
            id,
            input.version,
            context.now
          );
          return new Response(null, { status: 204 });
        },
      },
    },
  },
];
