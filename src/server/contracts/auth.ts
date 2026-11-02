import { z } from 'zod';
import { emailSchema } from './common';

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
