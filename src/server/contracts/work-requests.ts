import { z } from 'zod';
import { idSchema, paginationSchema } from './common';
import { maintenanceTypeSchema, orderSchema } from './work-orders';

export const workRequestUrgencySchema = z.enum(['low', 'normal', 'urgent']);
/** The reporter is taken from the session or token, never from the body. */
export const workRequestSchema = z
  .object({
    assetId: idSchema.nullable().default(null),
    title: orderSchema.shape.title,
    description: z.string().trim().max(2000).default(''),
    location: z.string().trim().max(150).default(''),
    urgency: workRequestUrgencySchema.default('normal'),
  })
  .strict();
export const workRequestFiltersSchema = paginationSchema
  .extend({
    /** `decided` is any accepted or declined request. */
    status: z.enum(['open', 'accepted', 'declined', 'decided']).optional(),
    assetId: idSchema.optional(),
    urgency: workRequestUrgencySchema.optional(),
    /** `triage`: most urgent first, then oldest first. */
    sort: z.enum(['newest', 'triage']).default('newest'),
  })
  .strict();
/** Work-order fields a triager may set instead of the values derived from the request. */
export const workRequestAcceptSchema = z
  .object({
    title: orderSchema.shape.title.optional(),
    priority: orderSchema.shape.priority.unwrap().optional(),
    maintenanceType: maintenanceTypeSchema.nullable().optional(),
    dueAt: z.string().datetime({ offset: true }).nullable().optional(),
    assetId: idSchema.nullable().optional(),
    note: z.string().trim().max(1000).default(''),
    version: z.number().int().positive(),
  })
  .strict();
export const workRequestDeclineSchema = z
  .object({
    reason: z.string().trim().min(1).max(1000),
    version: z.number().int().positive(),
  })
  .strict();
export type WorkRequestInput = z.infer<typeof workRequestSchema>;
