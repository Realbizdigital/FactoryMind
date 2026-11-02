import { z } from 'zod';
import { idSchema, paginationSchema } from './common';

export const energyTypes = [
  'electrical',
  'pneumatic',
  'hydraulic',
  'thermal',
  'chemical',
  'mechanical',
  'gravity',
] as const;
/** One place an asset's hazardous energy is isolated, in the order the procedure applies them. */
export const isolationPointSchema = z
  .object({
    energyType: z.enum(energyTypes),
    /** Where the isolation device is, such as "MCC-3, bucket 12". */
    location: z.string().trim().min(1).max(150),
    /** How to isolate, such as "Open the breaker, fit a personal lock and tag". */
    method: z.string().trim().min(1).max(300),
    /** How to prove it, such as "Press start at the local station; nothing moves". */
    verification: z.string().trim().min(1).max(300),
  })
  .strict();
export const isolationProcedurePatchSchema = z
  .object({
    /** Replaces every point; an empty list removes the procedure. */
    points: z.array(isolationPointSchema).max(30),
    /** The version read with the procedure: 0 for an asset that never had one. */
    version: z.number().int().min(0),
  })
  .strict();
export const permitSchema = z
  .object({
    workOrderId: idSchema,
    note: z.string().trim().max(1000).default(''),
  })
  .strict();
export const permitFiltersSchema = paginationSchema
  .extend({
    status: z.enum(['issued', 'closed', 'cancelled']).optional(),
    assetId: idSchema.optional(),
    workOrderId: idSchema.optional(),
  })
  .strict();
export const isolationSteps = ['applied', 'verified', 'removed'] as const;
export const isolationStepSchema = z
  .object({
    position: z.number().int().min(1).max(30),
    step: z.enum(isolationSteps),
    /** The person who did it, as named on their lock and tag. */
    by: z.string().trim().min(1).max(80),
    version: z.number().int().positive(),
  })
  .strict();
