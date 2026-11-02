import { z } from 'zod';
export const integrationScopes = [
  'assets:read',
  'assets:write',
  'telemetry:read',
  'telemetry:write',
  'reports:read',
  'reports:write',
  'work-orders:read',
  'work-orders:write',
  'planning:calculate',
  'summary:read',
  'audit:read',
  'alerts:read',
  'alerts:write',
  'production:read',
  'production:write',
  'inventory:read',
  'inventory:write',
  'requests:write',
] as const;
export type IntegrationScope = (typeof integrationScopes)[number];
/**
 * Scopes an asset-bound token may hold. The binding confines it to its own asset's paths,
 * where the alert and work-order reads reach only that asset's health index.
 */
export const assetBoundScopes: readonly IntegrationScope[] = [
  'assets:read',
  'telemetry:read',
  'telemetry:write',
  'alerts:read',
  'work-orders:read',
];
export const tokenCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    password: z.string().min(1).max(128),
    expiresInDays: z.number().int().min(1).max(90),
    scopes: z
      .array(z.enum(integrationScopes))
      .min(1)
      .max(integrationScopes.length)
      .refine(
        (scopes) => new Set(scopes).size === scopes.length,
        'Duplicate scopes are not allowed.'
      ),
    assetId: z.string().uuid().nullable().optional(),
    /** Required when the account has two-factor authentication on. */
    code: z.string().trim().min(6).max(32).optional(),
  })
  .strict()
  .refine(
    (input) =>
      !input.assetId ||
      input.scopes.every((scope) => assetBoundScopes.includes(scope)),
    'Asset-bound tokens support only asset, telemetry, alert and work-order read scopes and telemetry writes.'
  );
export type TokenMetadata = {
  id: string;
  name: string;
  prefix: string;
  scopes: IntegrationScope[];
  assetId: string | null;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};
