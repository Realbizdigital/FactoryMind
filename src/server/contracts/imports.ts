import { z } from 'zod';
import { IMPORT_CSV_LIMIT } from '@/lib/csv';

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
