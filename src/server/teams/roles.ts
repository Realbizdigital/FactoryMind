import {
  integrationScopes,
  type IntegrationScope,
} from '@/lib/integration-contracts';

export const workspaceRoles = [
  'admin',
  'planner',
  'technician',
  'viewer',
] as const;
export type WorkspaceRole = (typeof workspaceRoles)[number];
export type ActingRole = WorkspaceRole | 'owner';

const reads = integrationScopes.filter(
  (scope) => scope.endsWith(':read') && scope !== 'audit:read'
);
// Reporting a problem is the one write everyone in a workspace may make: it only adds a
// request to the triage queue, and turning it into work needs work-orders:write.
const viewer: IntegrationScope[] = [
  ...reads,
  'planning:calculate',
  'requests:write',
];
const technician: IntegrationScope[] = [
  ...viewer,
  'telemetry:write',
  'work-orders:write',
  'inventory:write',
  'production:write',
];
const planner: IntegrationScope[] = [
  ...technician,
  'assets:write',
  'alerts:write',
  'reports:write',
  'audit:read',
];
/** The API scopes each role may use in a shared workspace. */
export const roleScopes: Record<WorkspaceRole, readonly IntegrationScope[]> = {
  viewer,
  technician,
  planner,
  admin: integrationScopes,
};
export function roleAllows(role: ActingRole, scope: IntegrationScope) {
  return role === 'owner' || roleScopes[role].includes(scope);
}

/**
 * Audit events about the owner's own credentials and integrations. Members with access to
 * the audit log see the workspace's operational history, not these.
 */
export const PERSONAL_AUDIT_EVENTS = [
  'account.%',
  'api_token.%',
  'mfa.%',
  'session.%',
  'webhook.%',
];

/**
 * What a caller sees of a workspace's audit log: the owner (and the owner's API tokens)
 * every event with its chain hashes; members the operational history, without the
 * owner's personal events and without hashes. Every hash after a withheld event commits
 * to it, and its fields (an event name, a time to the millisecond, a few small values)
 * are few enough to guess and test against the next hash, so a member who saw hashes
 * could recover what the log withholds.
 */
export type AuditView = {
  hiddenEvents: readonly string[];
  chainHashes: boolean;
};
export function auditView(role: ActingRole): AuditView {
  return role === 'owner'
    ? { hiddenEvents: [], chainHashes: true }
    : { hiddenEvents: PERSONAL_AUDIT_EVENTS, chainHashes: false };
}
