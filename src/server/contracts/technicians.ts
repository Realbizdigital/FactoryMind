import { z } from 'zod';
import { idSchema, paginationSchema } from './common';
import { distinct } from './fields';

/** A trade such as Mechanical or Electrical, named freely and matched ignoring case. */
export const craftNameSchema = z.string().trim().min(1).max(60);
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
