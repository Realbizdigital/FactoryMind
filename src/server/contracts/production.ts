import { z } from 'zod';
import { idSchema, paginationSchema } from './common';

const downtimeReasonSchema = z
  .object({
    reason: z.string().trim().min(1).max(80),
    minutes: z.number().finite().min(0).max(10080),
  })
  .strict();
const runFields = {
  assetId: idSchema,
  startedAt: z.string().datetime({ offset: true }),
  endedAt: z.string().datetime({ offset: true }),
  plannedMinutes: z.number().finite().positive().max(10080),
  downtimeMinutes: z.number().finite().min(0).max(10080),
  downtimeReasons: z
    .array(downtimeReasonSchema)
    .max(50)
    .refine(
      (items) =>
        new Set(items.map((item) => item.reason.toLowerCase())).size ===
        items.length,
      'List each downtime reason once.'
    ),
  idealCycleSeconds: z.number().finite().min(0.001).max(86400),
  totalCount: z.number().int().min(0).max(1e9),
  goodCount: z.number().int().min(0).max(1e9),
  notes: z.string().max(2000),
};
export const productionRunSchema = z
  .object({
    ...runFields,
    downtimeMinutes: runFields.downtimeMinutes.default(0),
    downtimeReasons: runFields.downtimeReasons.default([]),
    notes: runFields.notes.default(''),
  })
  .strict();
export const productionRunPatchSchema = z
  .object(runFields)
  .partial()
  .extend({ version: z.number().int().positive() })
  .strict()
  .refine(
    (data) =>
      Object.entries(data).some(
        ([key, value]) => key !== 'version' && value !== undefined
      ),
    'Provide at least one changed field.'
  );
export const productionRunFiltersSchema = paginationSchema
  .extend({
    assetId: idSchema.optional(),
    since: z.string().datetime({ offset: true }).optional(),
    until: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export const oeeFiltersSchema = z
  .object({
    assetId: idSchema.optional(),
    since: z.string().datetime({ offset: true }).optional(),
    until: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export type ProductionRunInput = z.infer<typeof productionRunSchema>;
