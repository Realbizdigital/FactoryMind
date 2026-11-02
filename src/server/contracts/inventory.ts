import { z } from 'zod';
import {
  DEMAND_PERIODS,
  MINIMUM_PERIODS,
  type DemandPeriod,
} from '@/lib/stock-optimisation';
import { idSchema, paginationSchema } from './common';
import { distinct, money, quantity } from './fields';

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
