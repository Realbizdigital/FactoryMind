import { z } from 'zod';
import { workspaceRoles } from './roles';

export const invitationCreateSchema = z
  .object({
    role: z.enum(workspaceRoles),
    expiresInDays: z.number().int().min(1).max(14).default(7),
  })
  .strict();
export const invitationAcceptSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^fmi_[A-Za-z0-9_-]{32}$/),
  })
  .strict();
export const memberPatchSchema = z
  .object({ role: z.enum(workspaceRoles) })
  .strict();
export const teamSettingsSchema = z
  .object({ requireMfa: z.boolean() })
  .strict();
export const activeWorkspaceSchema = z
  .object({ workspaceId: z.string().uuid() })
  .strict();
