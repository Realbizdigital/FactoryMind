import { z } from 'zod';
import { riskClasses } from '@/lib/criticality';
import { idSchema, paginationSchema } from './common';

export const assetSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    equipmentType: z.string().trim().min(1).max(100),
    location: z.string().trim().max(150).default(''),
    status: z
      .enum(['active', 'maintenance', 'offline', 'retired'])
      .default('active'),
    /** Place the asset under another asset (site > line > machine > component). */
    parentId: idSchema.nullable().optional(),
  })
  .strict();
export const riskClassSchema = z.enum(riskClasses);
export const assetFiltersSchema = paginationSchema
  .extend({
    parentId: idSchema.optional(),
    riskClass: riskClassSchema.optional(),
  })
  .strict();
export const assetHealthFiltersSchema = paginationSchema
  .extend({
    equipmentType: z.string().trim().min(1).max(100).optional(),
    /** Only assets below this one, at any depth. */
    parentId: idSchema.optional(),
  })
  .strict();
export const assetPatchSchema = assetSchema
  .partial()
  .extend({
    // Creation defaults must not overwrite persisted fields during PATCH.
    location: assetSchema.shape.location.unwrap().optional(),
    status: assetSchema.shape.status.unwrap().optional(),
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
/** 1 (negligible consequence, rare) to 5 (catastrophic, almost certain). */
const criticalityScore = z.number().int().min(1).max(5);
/** Replaces an asset's criticality assessment; risk and class are derived from the scores. */
export const criticalityAssessmentSchema = z
  .object({
    safety: criticalityScore,
    environment: criticalityScore,
    production: criticalityScore,
    cost: criticalityScore,
    likelihood: criticalityScore,
    /** The basis for the scores, such as the failure the assessors had in mind. */
    note: z.string().trim().max(1000).default(''),
    /** The version read with the assessment: 0 for an asset never assessed. */
    version: z.number().int().min(0),
  })
  .strict();
export type AssetInput = z.infer<typeof assetSchema>;
