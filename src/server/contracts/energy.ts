import { z } from 'zod';
import { dateSchema, idSchema } from './common';
import { distinct, metricName } from './fields';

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
