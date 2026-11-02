import { z } from 'zod';
import { analysisDraftSchema, recordSchema } from '@/lib/analysis-history';
import { scorecardPeriods } from '@/lib/scorecard';
import { dateSchema, idSchema, paginationSchema } from './common';

export const reportCreateSchema = analysisDraftSchema
  .extend({ clientId: idSchema.optional() })
  .strict();
export const reportPatchSchema = analysisDraftSchema
  .pick({ title: true, summary: true })
  .partial()
  .extend({
    status: z.enum(['new', 'reviewed']).optional(),
    version: z.number().int().positive(),
  })
  .strict()
  .refine(
    (data) =>
      data.title !== undefined ||
      data.summary !== undefined ||
      data.status !== undefined,
    'Provide at least one changed field.'
  );
export const importSchema = z
  .object({ records: z.array(recordSchema).min(1).max(200) })
  .strict();
export const reportFiltersSchema = paginationSchema
  .extend({
    kind: z
      .enum(['fault', 'optimization', 'ergonomics', 'planning'])
      .optional(),
    status: z.enum(['new', 'reviewed']).optional(),
    search: z.string().trim().max(120).optional(),
    since: dateSchema.optional(),
    until: dateSchema.optional(),
  })
  .strict()
  .refine(
    (data) => !data.since || !data.until || data.since <= data.until,
    'Invalid date range.'
  );
export type ReportFilters = z.infer<typeof reportFiltersSchema>;
export const scorecardFiltersSchema = z
  .object({
    period: z.enum(scorecardPeriods).default('month'),
    /** Any instant in the period to report; default now. */
    at: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
