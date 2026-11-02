import { z } from 'zod';
import { analysisDraftSchema, recordSchema } from '@/lib/analysis-history';
import { isIsoWeek } from '@/lib/iso-week';
import { riskClasses } from '@/lib/criticality';
import { IMPORT_CSV_LIMIT } from '@/lib/csv';
import type { ConfidenceLevel } from '@/lib/reliability-growth';
import {
  DEMAND_PERIODS,
  MINIMUM_PERIODS,
  type DemandPeriod,
} from '@/lib/stock-optimisation';
import { scorecardPeriods } from '@/lib/scorecard';
export const idSchema = z.string().uuid();
const distinct = <T>(values: T[]) => new Set(values).size === values.length;
export const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const passwordSchema = z.string().min(12).max(128);
export const registerSchema = z
  .object({
    email: emailSchema,
    name: z.string().trim().min(1).max(100),
    password: passwordSchema,
    registrationToken: z.string().min(1).max(256),
  })
  .strict();
/** A six-digit authenticator code or a recovery code such as `k7m2p-x9q4h`. */
const secondFactorSchema = z.string().trim().min(6).max(32);
export const loginSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1).max(128),
    code: secondFactorSchema.optional(),
  })
  .strict();
export const passwordChangeSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: passwordSchema,
    code: secondFactorSchema.optional(),
  })
  .strict();
export const mfaSetupSchema = z
  .object({ password: z.string().min(1).max(128) })
  .strict();
export const mfaEnableSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'Enter the 6-digit code.'),
  })
  .strict();
export const mfaConfirmSchema = z
  .object({ password: z.string().min(1).max(128), code: secondFactorSchema })
  .strict();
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
export const versionSchema = z
  .object({ version: z.number().int().positive() })
  .strict();
export const importSchema = z
  .object({ records: z.array(recordSchema).min(1).max(200) })
  .strict();
export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const time = Date.parse(value + 'T00:00:00.000Z');
    return (
      Number.isFinite(time) &&
      new Date(time).toISOString().slice(0, 10) === value
    );
  }, 'Invalid calendar date.');
export const paginationSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(10000).default(0),
  })
  .strict();
/** The most chain positions one page of the audit stream reads. */
export const AUDIT_STREAM_PAGE_LIMIT = 1000;
export const auditStreamSchema = z
  .object({
    /** The last position already read; 0 reads from the start of the chain. */
    after: z.coerce
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER)
      .default(0),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(AUDIT_STREAM_PAGE_LIMIT)
      .default(500),
    format: z.enum(['json', 'ndjson', 'cef']).default('json'),
  })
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
export const maintenanceTypeSchema = z.enum([
  'corrective',
  'preventive',
  'inspection',
]);
/** Failure codes are short upper-case identifiers such as `LEAK` or `MISALIGN`. */
const failureCodeValue = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9_-]{2,20}$/, 'Use 2-20 letters, digits, - or _.');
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
/** A trade such as Mechanical or Electrical, named freely and matched ignoring case. */
export const craftNameSchema = z.string().trim().min(1).max(60);
/** Planned labour for one work order, in hours. */
export const estimatedHoursSchema = z.number().finite().positive().max(10000);
/** An ISO 8601 week such as 2026-W46, counted in UTC. */
export const isoWeekSchema = z
  .string()
  .regex(/^\d{4}-W\d{2}$/, 'Use an ISO week such as 2026-W46.')
  .refine(isIsoWeek, 'That year has no such week.');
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
export const craftCreateSchema = z.object({ name: craftNameSchema }).strict();
export const craftPatchSchema = z
  .object({
    name: craftNameSchema.optional(),
    active: z.boolean().optional(),
    version: z.number().int().positive(),
  })
  .strict()
  .refine(
    (data) => data.name !== undefined || data.active !== undefined,
    'Change the name or the active flag.'
  );
const technicianCrafts = z
  .array(craftNameSchema)
  .max(20)
  .refine(
    (names) => distinct(names.map((name) => name.toLowerCase())),
    'List each craft once.'
  );
/** Hours a technician is available for maintenance in a normal week. */
const weeklyHours = z.number().finite().min(0).max(168);
/** A technician is a workspace member (by user ID) or a contractor named here. */
export const technicianSchema = z
  .object({
    memberId: idSchema.optional(),
    name: z.string().trim().min(1).max(80).optional(),
    crafts: technicianCrafts.default([]),
    weeklyHours: weeklyHours.default(40),
  })
  .strict()
  .refine(
    (data) => (data.memberId === undefined) !== (data.name === undefined),
    {
      message:
        'Give a memberId for a workspace member or a name for a contractor.',
      path: ['memberId'],
    }
  );
export const technicianPatchSchema = z
  .object({
    /** Contractors only: a member technician carries the member's account name. */
    name: z.string().trim().min(1).max(80).optional(),
    /** Replaces every craft the technician holds. */
    crafts: technicianCrafts.optional(),
    weeklyHours: weeklyHours.optional(),
    active: z.boolean().optional(),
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
export const technicianFiltersSchema = paginationSchema
  .extend({
    active: z.enum(['true', 'false']).optional(),
    craft: craftNameSchema.optional(),
  })
  .strict();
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
export type WorkRequestInput = z.infer<typeof workRequestSchema>;
export type ReportFilters = z.infer<typeof reportFiltersSchema>;
export type AssetInput = z.infer<typeof assetSchema>;
export type OrderInput = z.infer<typeof orderSchema>;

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
const metricName = z.string().trim().min(1).max(64);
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
export const reliabilityFiltersSchema = z
  .object({
    since: z.string().datetime({ offset: true }).optional(),
    until: z.string().datetime({ offset: true }).optional(),
    assetId: idSchema.optional(),
  })
  .strict();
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
const quantity = z.number().finite().positive().max(1e9);
const money = z.number().finite().min(0).max(1e9);
/**
 * 0 for none; otherwise at least 0.001, like meter intervals, so the suggestion of whole
 * multiples that clears a reorder point of up to 1e9 stays an exact, finite count.
 */
const reorderQuantity = z
  .number()
  .finite()
  .max(1e9)
  .refine(
    (value) => value === 0 || value >= 0.001,
    'Use 0 for no reorder quantity, or at least 0.001.'
  );
export const partSchema = z
  .object({
    sku: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(120),
    unit: z.string().trim().min(1).max(16).default('each'),
    unitCost: money.default(0),
    initialQuantity: z.number().finite().min(0).max(1e9).default(0),
    reorderPoint: z.number().finite().min(0).max(1e9).default(0),
    reorderQuantity: reorderQuantity.default(0),
    location: z.string().trim().max(120).default(''),
  })
  .strict();
export const partPatchSchema = z
  .object({
    sku: z.string().trim().min(1).max(64).optional(),
    name: z.string().trim().min(1).max(120).optional(),
    unit: z.string().trim().min(1).max(16).optional(),
    unitCost: money.optional(),
    reorderPoint: z.number().finite().min(0).max(1e9).optional(),
    reorderQuantity: reorderQuantity.optional(),
    location: z.string().trim().max(120).optional(),
    active: z.boolean().optional(),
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
export const partFiltersSchema = paginationSchema
  .extend({
    search: z.string().trim().max(120).optional(),
    lowStock: z.enum(['true', 'false']).optional(),
    active: z.enum(['true', 'false']).optional(),
  })
  .strict();
export const stockMovementSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('receive'),
      quantity,
      unitCost: money.optional(),
      note: z.string().trim().max(500).default(''),
    })
    .strict(),
  z
    .object({
      kind: z.literal('adjust'),
      quantity: z
        .number()
        .finite()
        .min(-1e9)
        .max(1e9)
        .refine((value) => value !== 0, 'Adjust by a nonzero quantity.'),
      note: z.string().trim().min(1).max(500),
    })
    .strict(),
]);
export type PartInput = z.infer<typeof partSchema>;
export type StockMovement = z.infer<typeof stockMovementSchema>;
const supplierName = z.string().trim().min(1).max(120);
const supplierReference = z.string().trim().max(64);
const purchaseNote = z.string().trim().max(1000);
const expectedAt = z.string().datetime({ offset: true }).nullable();
export const purchaseLinesSchema = z
  .array(
    z
      .object({
        partId: idSchema,
        quantity,
        /** Default: the part's current average cost. */
        unitCost: money.optional(),
      })
      .strict()
  )
  .min(1)
  .max(200)
  .refine(
    (lines) => distinct(lines.map((line) => line.partId)),
    'List each part once.'
  );
export const purchaseOrderSchema = z
  .object({
    supplier: supplierName,
    supplierReference: supplierReference.default(''),
    supplierEmail: emailSchema.nullable().default(null),
    expectedAt: expectedAt.default(null),
    note: purchaseNote.default(''),
    lines: purchaseLinesSchema,
  })
  .strict();
export const purchaseOrderPatchSchema = z
  .object({
    supplier: supplierName.optional(),
    supplierReference: supplierReference.optional(),
    supplierEmail: emailSchema.nullable().optional(),
    expectedAt: expectedAt.optional(),
    note: purchaseNote.optional(),
    /** Replaces every line of a draft. */
    lines: purchaseLinesSchema.optional(),
    status: z.enum(['ordered', 'cancelled']).optional(),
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
export const purchaseOrderFiltersSchema = paginationSchema
  .extend({
    /** `open` is any order not yet received or cancelled, drafts included. */
    status: z
      .enum([
        'draft',
        'ordered',
        'partially_received',
        'received',
        'cancelled',
        'open',
      ])
      .optional(),
    /** Supplier name or reference, or an order number such as PO-000042. */
    search: z.string().trim().max(120).optional(),
    partId: idSchema.optional(),
  })
  .strict();
export const purchaseReceiptSchema = z
  .object({
    lines: z
      .array(z.object({ lineId: idSchema, quantity }).strict())
      .min(1)
      .max(200)
      .refine(
        (lines) => distinct(lines.map((line) => line.lineId)),
        'List each line once.'
      ),
    note: z.string().trim().max(500).default(''),
    /** The order version the receipt was entered against, so a retry cannot post twice. */
    version: z.number().int().positive(),
  })
  .strict();
export const reorderDraftSchema = z
  .object({
    supplier: supplierName,
    /** Only these parts; by default every part that needs ordering. */
    partIds: z
      .array(idSchema)
      .min(1)
      .max(200)
      .refine(distinct, 'List each part once.')
      .optional(),
  })
  .strict();
/**
 * Parameters of a stock optimisation: the query coerces them from text, and an apply
 * sends back the numbers its report returned.
 */
const optimisationParameters = (number: () => z.ZodNumber) => ({
  period: z.enum(['week', 'month']),
  periods: number().int().min(MINIMUM_PERIODS).max(DEMAND_PERIODS.week.maximum),
  leadTimeDays: number().int().min(1).max(365),
  /** Cycle service level: the chance that a replenishment arrives before stock runs out. */
  serviceLevel: number().min(0.8).max(0.999),
  /** The cost of placing one order, in the currency of unit costs. */
  orderingCost: number().positive().max(1e6),
  /** The yearly cost of holding a part, as a fraction of its unit cost. */
  holdingRate: number().min(0.01).max(1),
});
/** At most about three years of history: 156 weeks or 36 months. */
const withinHistory = (data: { period: DemandPeriod; periods?: number }) =>
  data.periods === undefined ||
  data.periods <= DEMAND_PERIODS[data.period].maximum;
const historyLimit = {
  message: `Analyse at most ${DEMAND_PERIODS.week.maximum} weeks or ${DEMAND_PERIODS.month.maximum} months.`,
  path: ['periods'],
};
const query = optimisationParameters(() => z.coerce.number());
export const optimisationFiltersSchema = paginationSchema
  .extend({
    period: query.period.default('month'),
    /** Default: 52 weeks or 12 months, about a year. */
    periods: query.periods.optional(),
    until: z.string().datetime({ offset: true }).optional(),
    leadTimeDays: query.leadTimeDays.default(14),
    serviceLevel: query.serviceLevel.default(0.95),
    orderingCost: query.orderingCost.default(50),
    holdingRate: query.holdingRate.default(0.25),
    abc: z.enum(['A', 'B', 'C']).optional(),
    xyz: z.enum(['X', 'Y', 'Z']).optional(),
    /** Only parts whose recommendation would change a setting, or only the others. */
    changed: z.enum(['true', 'false']).optional(),
  })
  .strict()
  .refine(withinHistory, historyLimit)
  .transform(({ periods, ...data }) => ({
    ...data,
    periods: periods ?? DEMAND_PERIODS[data.period].default,
  }));
export const optimisationApplySchema = z
  .object({
    /** The report's parameters, so the recommendations are worked out again as shown. */
    parameters: z
      .object({
        ...optimisationParameters(() => z.number()),
        until: z.string().datetime({ offset: true }),
      })
      .strict()
      .refine(withinHistory, historyLimit),
    settings: z
      .array(z.enum(['reorderPoint', 'reorderQuantity']))
      .min(1)
      .max(2)
      .refine(distinct, 'List each setting once.')
      .default(['reorderPoint', 'reorderQuantity']),
    /** The parts to change, at the versions the analysis read. */
    parts: z
      .array(
        z
          .object({ partId: idSchema, version: z.number().int().positive() })
          .strict()
      )
      .min(1)
      .max(200)
      .refine(
        (parts) => distinct(parts.map((part) => part.partId)),
        'List each part once.'
      ),
  })
  .strict();
/** The most assets an energy analysis sums, for its meters and for its output. */
export const ENERGY_ASSET_LIMIT = 20;
const energyAssets = z
  .string()
  .max(ENERGY_ASSET_LIMIT * 37)
  .transform((value) => value.split(','))
  .pipe(
    z
      .array(idSchema)
      .min(1)
      .max(ENERGY_ASSET_LIMIT)
      .refine(distinct, 'List each asset once.')
  );
/** Inclusive UTC days; the operation fills in and checks the periods. */
export const energyFiltersSchema = z
  .object({
    /** Comma-separated: the assets whose meters make up the energy boundary. */
    assetIds: energyAssets,
    /** Comma-separated: the assets whose good units are the output; default assetIds. */
    outputAssetIds: energyAssets.optional(),
    metric: metricName,
    /** A cumulative energy counter, or power samples integrated over time. */
    measure: z.enum(['counter', 'power']).default('counter'),
    baselineStart: dateSchema.optional(),
    baselineEnd: dateSchema.optional(),
    reportingStart: dateSchema.optional(),
    reportingEnd: dateSchema.optional(),
    /** Probability that a day without a change in performance lies within its interval. */
    confidence: z
      .enum(['0.9', '0.95', '0.99'])
      .default('0.95')
      .transform(Number),
  })
  .strict();
export type PurchaseOrderInput = z.infer<typeof purchaseOrderSchema>;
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
export const scorecardFiltersSchema = z
  .object({
    period: z.enum(scorecardPeriods).default('month'),
    /** Any instant in the period to report; default now. */
    at: z.string().datetime({ offset: true }).optional(),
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
/** CSV text to import as assets or parts; a dry run unless dryRun is false. */
export const csvImportSchema = z
  .object({
    csv: z.string().min(1).max(IMPORT_CSV_LIMIT),
    dryRun: z.boolean().default(true),
    /** The planHash of the dry run that was reviewed; refused if the plan changed. */
    planHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .strict()
  .refine((data) => !data.dryRun || data.planHash === undefined, {
    message: 'planHash applies only when dryRun is false.',
    path: ['planHash'],
  });
