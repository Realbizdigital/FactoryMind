import { z } from 'zod';

// Building blocks shared by several domains. They are not part of the public contract
// surface, so the index does not re-export this module.
export const distinct = <T>(values: T[]) =>
  new Set(values).size === values.length;
/** Failure codes are short upper-case identifiers such as `LEAK` or `MISALIGN`. */
export const failureCodeValue = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9_-]{2,20}$/, 'Use 2-20 letters, digits, - or _.');
export const metricName = z.string().trim().min(1).max(64);
export const quantity = z.number().finite().positive().max(1e9);
export const money = z.number().finite().min(0).max(1e9);
