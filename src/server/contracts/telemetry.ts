import { z } from 'zod';
import { idSchema, paginationSchema } from './common';
import { metricName } from './fields';

export const readingsSchema = z
  .record(
    z.string().trim().min(1).max(64),
    z.number().finite().min(-1e12).max(1e12)
  )
  .refine(
    (value) => Object.keys(value).length > 0 && Object.keys(value).length <= 64,
    'Provide 1-64 named readings.'
  );
export const telemetrySchema = z
  .object({
    batchId: idSchema.optional(),
    samples: z
      .array(
        z
          .object({
            recordedAt: z.string().datetime({ offset: true }),
            readings: readingsSchema,
          })
          .strict()
      )
      .min(1)
      .max(100),
  })
  .strict();
export const telemetryFiltersSchema = paginationSchema
  .extend({
    since: z.string().datetime({ offset: true }).optional(),
    until: z.string().datetime({ offset: true }).optional(),
  })
  .strict()
  .refine(
    (data) =>
      !data.since ||
      !data.until ||
      Date.parse(data.since) <= Date.parse(data.until),
    'Invalid date range.'
  );
export const telemetrySummarySchema = z
  .object({
    metric: z.string().trim().min(1).max(64),
    bucket: z.enum(['hour', 'day']).default('hour'),
    since: z.string().datetime({ offset: true }).optional(),
    until: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
const alertOperator = z.enum(['gt', 'gte', 'lt', 'lte']);
const alertSeverity = z.enum(['warning', 'critical']);
export const alertRuleSchema = z
  .object({
    assetId: idSchema,
    name: z.string().trim().min(1).max(120),
    metric: metricName,
    operator: alertOperator,
    threshold: z.number().finite().min(-1e12).max(1e12),
    severity: alertSeverity.default('warning'),
    enabled: z.boolean().default(true),
    createWorkOrder: z.boolean().default(false),
  })
  .strict();
export const alertRulePatchSchema = alertRuleSchema
  .omit({ assetId: true })
  .partial()
  .extend({
    severity: alertSeverity.optional(),
    enabled: z.boolean().optional(),
    createWorkOrder: z.boolean().optional(),
    version: z.number().int().positive(),
  })
  .strict()
  .refine(
    (data) =>
      Object.entries(data).some(
        ([key, value]) => key !== 'version' && value !== undefined
      ),
    'Provide at least one changed field.'
  );
export const alertRuleFiltersSchema = paginationSchema
  .extend({ assetId: idSchema.optional() })
  .strict();
export const alertFiltersSchema = paginationSchema
  .extend({
    status: z.enum(['open', 'acknowledged', 'resolved', 'active']).optional(),
    severity: alertSeverity.optional(),
    assetId: idSchema.optional(),
  })
  .strict();
export const alertPatchSchema = z
  .object({
    status: z.enum(['open', 'acknowledged', 'resolved']),
    version: z.number().int().positive(),
  })
  .strict();
export type AlertRuleInput = z.infer<typeof alertRuleSchema>;
export const telemetryAnomalySchema = z
  .object({
    metric: metricName,
    since: z.string().datetime({ offset: true }).optional(),
    until: z.string().datetime({ offset: true }).optional(),
    cutoff: z.coerce.number().min(2).max(10).default(3.5),
    projectTo: z.coerce.number().finite().min(-1e12).max(1e12).optional(),
  })
  .strict();
