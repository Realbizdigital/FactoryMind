import { z } from 'zod';
import { isIsoWeek } from '@/lib/iso-week';
import { idSchema, paginationSchema } from './common';
import { craftNameSchema } from './technicians';

/** Planned labour for one work order, in hours. */
export const estimatedHoursSchema = z.number().finite().positive().max(10000);
/** An ISO 8601 week such as 2026-W46, counted in UTC. */
export const isoWeekSchema = z
  .string()
  .regex(/^\d{4}-W\d{2}$/, 'Use an ISO week such as 2026-W46.')
  .refine(isIsoWeek, 'That year has no such week.');
/** How many weeks, from the current one, capacity planning looks at. */
export const capacityFiltersSchema = z
  .object({ weeks: z.coerce.number().int().min(1).max(12).default(4) })
  .strict();
/** Propose, and with `apply` write, a schedule that keeps each week within capacity. */
export const scheduleLevelSchema = z
  .object({
    weeks: z.number().int().min(1).max(12).default(4),
    apply: z.boolean().default(false),
    /** The planId of the proposal being applied, so exactly what was previewed is written. */
    planId: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .strict()
  .refine((data) => !data.apply || data.planId !== undefined, {
    message: 'Give the planId of the proposal to apply it.',
    path: ['planId'],
  });
const priorityLevel = z.enum(['low', 'medium', 'high', 'critical']);
const plannedType = z.enum(['preventive', 'inspection']);
const leadBeforeInterval = (data: {
  leadDays?: number;
  intervalDays?: number;
}) =>
  data.leadDays === undefined ||
  data.intervalDays === undefined ||
  data.leadDays < data.intervalDays;
export const checklistItemSchema = z
  .object({
    description: z.string().trim().min(1).max(200),
    required: z.boolean().default(true),
  })
  .strict();
export const checklistTemplateSchema = z.array(checklistItemSchema).max(50);
/** The craft and estimate each generated work order starts with, so planned work has a load. */
const plannedWork = {
  craft: craftNameSchema.nullable().optional(),
  estimatedHours: estimatedHoursSchema.nullable().optional(),
};
export const scheduleSchema = z
  .object({
    assetId: idSchema.nullable().optional(),
    title: z.string().trim().min(1).max(160),
    description: z.string().max(4000).default(''),
    priority: priorityLevel.default('medium'),
    maintenanceType: plannedType.default('preventive'),
    intervalDays: z.number().int().min(1).max(3650),
    leadDays: z.number().int().min(0).max(365).default(0),
    firstDueAt: z.string().datetime({ offset: true }),
    active: z.boolean().default(true),
    checklist: checklistTemplateSchema.default([]),
    ...plannedWork,
  })
  .strict()
  .refine(leadBeforeInterval, {
    message: 'leadDays must be shorter than intervalDays.',
    path: ['leadDays'],
  });
export const schedulePatchSchema = z
  .object({
    assetId: idSchema.nullable().optional(),
    title: z.string().trim().min(1).max(160).optional(),
    description: z.string().max(4000).optional(),
    priority: priorityLevel.optional(),
    maintenanceType: plannedType.optional(),
    intervalDays: z.number().int().min(1).max(3650).optional(),
    leadDays: z.number().int().min(0).max(365).optional(),
    nextDueAt: z.string().datetime({ offset: true }).optional(),
    active: z.boolean().optional(),
    checklist: checklistTemplateSchema.optional(),
    ...plannedWork,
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
export const scheduleFiltersSchema = paginationSchema
  .extend({
    assetId: idSchema.optional(),
    active: z.enum(['true', 'false']).optional(),
  })
  .strict();
export type ScheduleInput = z.infer<typeof scheduleSchema>;
const meterValue = z.number().finite().min(0).max(1e12);
/** At least 0.001 so that adding an interval always moves a counter of up to 1e12. */
const meterInterval = z.number().finite().min(0.001).max(1e12);
/** Maintenance due every `interval` units of a telemetry counter (run hours, cycles...). */
export const meterPlanSchema = z
  .object({
    assetId: idSchema,
    title: z.string().trim().min(1).max(160),
    description: z.string().max(4000).default(''),
    priority: priorityLevel.default('medium'),
    maintenanceType: plannedType.default('preventive'),
    metric: z.string().trim().min(1).max(64),
    interval: meterInterval,
    lead: meterValue.default(0),
    /** Counter value of the first service; default the latest reading plus one interval. */
    nextDue: meterValue.optional(),
    active: z.boolean().default(true),
    checklist: checklistTemplateSchema.default([]),
    ...plannedWork,
  })
  .strict()
  .refine((data) => data.lead < data.interval, {
    message: 'lead must be smaller than interval.',
    path: ['lead'],
  });
export const meterPlanPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(160).optional(),
    description: z.string().max(4000).optional(),
    priority: priorityLevel.optional(),
    maintenanceType: plannedType.optional(),
    interval: meterInterval.optional(),
    lead: meterValue.optional(),
    nextDue: meterValue.optional(),
    active: z.boolean().optional(),
    checklist: checklistTemplateSchema.optional(),
    ...plannedWork,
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
export const meterPlanFiltersSchema = paginationSchema
  .extend({
    assetId: idSchema.optional(),
    active: z.enum(['true', 'false']).optional(),
  })
  .strict();
