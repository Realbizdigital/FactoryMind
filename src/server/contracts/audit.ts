import { z } from 'zod';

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
