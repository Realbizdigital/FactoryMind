import { z } from 'zod';
import type { ConfidenceLevel } from '@/lib/reliability-growth';
import { riskClassSchema } from './assets';
import { idSchema } from './common';
import { failureCodeValue } from './fields';

export const failureKinds = ['problem', 'cause', 'remedy'] as const;
export const failureCodeCreateSchema = z
  .object({
    kind: z.enum(failureKinds),
    code: failureCodeValue,
    label: z.string().trim().min(1).max(80),
  })
  .strict();
export const failureCodePatchSchema = z
  .object({
    label: z.string().trim().min(1).max(80).optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine(
    (data) => data.label !== undefined || data.active !== undefined,
    'Change the label or the active flag.'
  );
export const paretoFiltersSchema = z
  .object({
    by: z.enum(['problem', 'cause', 'remedy', 'asset']).default('problem'),
    since: z.string().datetime({ offset: true }).optional(),
    until: z.string().datetime({ offset: true }).optional(),
    assetId: idSchema.optional(),
    /** Only failures on assets of this criticality class. */
    riskClass: riskClassSchema.optional(),
  })
  .strict();
const replacementCost = z.coerce.number().finite().positive().max(1e9);
export const weibullFiltersSchema = z
  .object({
    assetId: idSchema.optional(),
    /** Pool every asset of this equipment type, assumed to be identical items. */
    equipmentType: z.string().trim().min(1).max(100).optional(),
    problemCode: failureCodeValue.optional(),
    since: z.string().datetime({ offset: true }).optional(),
    until: z.string().datetime({ offset: true }).optional(),
    preventiveCost: replacementCost.optional(),
    correctiveCost: replacementCost.optional(),
    /** Comma-separated ages in hours at which to report survival. */
    ages: z
      .string()
      .max(120)
      .regex(/^\d+(\.\d+)?(,\d+(\.\d+)?){0,5}$/, 'Use up to six ages in hours.')
      .transform((value) => value.split(',').map(Number))
      .refine(
        (ages) => ages.every((age) => age > 0 && age <= 1e6),
        'Each age must be above 0 and at most 1,000,000 hours.'
      )
      .optional(),
  })
  .strict()
  .refine((data) => !data.assetId !== !data.equipmentType, {
    message: 'Choose either assetId or equipmentType.',
    path: ['assetId'],
  })
  .refine(
    (data) =>
      (data.preventiveCost === undefined) ===
      (data.correctiveCost === undefined),
    {
      message: 'Give both costs to optimise a replacement interval.',
      path: ['correctiveCost'],
    }
  );
export const growthFiltersSchema = z
  .object({
    assetId: idSchema.optional(),
    /** Pool every asset of this equipment type on one operating-time axis. */
    equipmentType: z.string().trim().min(1).max(100).optional(),
    problemCode: failureCodeValue.optional(),
    since: z.string().datetime({ offset: true }).optional(),
    until: z.string().datetime({ offset: true }).optional(),
    /** Two-sided level of the interval for β; one minus it is the test's significance. */
    confidence: z
      .enum(['0.8', '0.9', '0.95', '0.99'])
      .default('0.9')
      .transform((value) => Number(value) as ConfidenceLevel),
    horizonDays: z.coerce.number().int().min(1).max(366).default(30),
  })
  .strict()
  .refine((data) => !(data.assetId && data.equipmentType), {
    message:
      'Choose assetId, equipmentType or neither for the whole workspace.',
    path: ['assetId'],
  });
export const reliabilityFiltersSchema = z
  .object({
    since: z.string().datetime({ offset: true }).optional(),
    until: z.string().datetime({ offset: true }).optional(),
    assetId: idSchema.optional(),
  })
  .strict();
