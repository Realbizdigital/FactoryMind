import { z } from 'zod';
import { riskClassSchema } from './assets';
import { idSchema, paginationSchema } from './common';
import { failureCodeValue } from './fields';
import { estimatedHoursSchema, isoWeekSchema } from './planning';
import { craftNameSchema } from './technicians';

export const maintenanceTypeSchema = z.enum([
  'corrective',
  'preventive',
  'inspection',
]);
export const orderSchema = z
  .object({
    assetId: idSchema.nullable().optional(),
    title: z.string().trim().min(1).max(160),
    description: z.string().max(4000).default(''),
    /** Without one, the asset's criticality class sets it (A high, B medium, C low), else medium. */
    priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
    dueAt: z.string().datetime({ offset: true }).nullable().optional(),
    maintenanceType: maintenanceTypeSchema.nullable().optional(),
    /** Failure report: what failed, why, and what fixed it (codes from the catalogue). */
    problemCode: failureCodeValue.nullable().optional(),
    causeCode: failureCodeValue.nullable().optional(),
    remedyCode: failureCodeValue.nullable().optional(),
    /** Production time lost to this failure, in minutes (up to one year). */
    downtimeMinutes: z
      .number()
      .finite()
      .min(0)
      .max(527040)
      .nullable()
      .optional(),
    /** The technician responsible for the work. */
    assigneeId: idSchema.nullable().optional(),
    /** The craft the work needs, by name from the workspace catalogue. */
    craft: craftNameSchema.nullable().optional(),
    /** Planned labour, in hours. */
    estimatedHours: estimatedHoursSchema.nullable().optional(),
    /** The week the work is planned for. */
    scheduledWeek: isoWeekSchema.nullable().optional(),
  })
  .strict();
export const orderPatchSchema = orderSchema
  .partial()
  .extend({
    description: orderSchema.shape.description.unwrap().optional(),
    priority: orderSchema.shape.priority.unwrap().optional(),
    status: z
      .enum(['open', 'in_progress', 'completed', 'cancelled'])
      .optional(),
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
export const orderFiltersSchema = paginationSchema
  .extend({
    priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
    assetId: idSchema.optional(),
    dueBefore: z.string().datetime({ offset: true }).optional(),
    sort: z.enum(['newest', 'due']).default('newest'),
    maintenanceType: maintenanceTypeSchema.optional(),
    status: z
      .enum(['open', 'in_progress', 'completed', 'cancelled'])
      .optional(),
    /** With assetId, also list orders for every asset below it. */
    includeDescendants: z.enum(['true', 'false']).optional(),
    assigneeId: idSchema.optional(),
    craft: craftNameSchema.optional(),
    scheduledWeek: isoWeekSchema.optional(),
    /** Only work on assets of this criticality class. */
    riskClass: riskClassSchema.optional(),
  })
  .strict()
  .refine((data) => !data.includeDescendants || data.assetId, {
    message: 'includeDescendants requires assetId.',
    path: ['includeDescendants'],
  });
export const slaPrioritySchema = z.enum(['critical', 'high', 'medium', 'low']);
/** Wall-clock hours from opening a work order: 15 minutes to a year. */
const slaHours = z.number().finite().min(0.25).max(8760);
export const slaTargetPatchSchema = z
  .object({
    /** Opened to in progress; null removes the target. */
    responseHours: slaHours.nullable().optional(),
    /** Opened to completed; null removes the target. */
    resolutionHours: slaHours.nullable().optional(),
    /** The version read with the targets: 0 for a priority that never had any. */
    version: z.number().int().min(0),
  })
  .strict()
  .refine(
    (data) =>
      data.responseHours !== undefined || data.resolutionHours !== undefined,
    'Change the response or the resolution target.'
  );
/** Work orders opened in the window, by default the 90 days before now. */
export const slaReportFiltersSchema = z
  .object({
    since: z.string().datetime({ offset: true }).optional(),
    until: z.string().datetime({ offset: true }).optional(),
    assetId: idSchema.optional(),
  })
  .strict();
export type OrderInput = z.infer<typeof orderSchema>;
export const orderPartSchema = z
  .object({
    partId: idSchema,
    quantity: z.number().finite().positive().max(1e9),
    kind: z.enum(['issue', 'return']).default('issue'),
    note: z.string().trim().max(500).default(''),
  })
  .strict();
export const laborSchema = z
  .object({
    technician: z.string().trim().min(1).max(80),
    hours: z.number().finite().positive().max(24),
    hourlyRate: z.number().finite().min(0).max(1e6).default(0),
    performedAt: z.string().datetime({ offset: true }).optional(),
    note: z.string().trim().max(500).default(''),
  })
  .strict();
export const maintenanceCostFiltersSchema = z
  .object({
    assetId: idSchema.optional(),
    since: z.string().datetime({ offset: true }).optional(),
    until: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export const checklistPatchSchema = z
  .object({
    done: z.boolean().optional(),
    note: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine(
    (data) => data.done !== undefined || data.note !== undefined,
    'Provide done or note.'
  );
