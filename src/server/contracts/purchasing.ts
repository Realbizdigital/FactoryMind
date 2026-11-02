import { z } from 'zod';
import { emailSchema, idSchema, paginationSchema } from './common';
import { distinct, money, quantity } from './fields';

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
export type PurchaseOrderInput = z.infer<typeof purchaseOrderSchema>;
