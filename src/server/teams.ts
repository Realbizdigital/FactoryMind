import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  integrationScopes,
  type IntegrationScope,
} from '@/lib/integration-contracts';
import type { User } from './auth';
import { audit, runAsActor } from './audit';
import { transaction } from './database';
import { ApiError, notFound } from './errors';
import { consumeLimits } from './rate-limit';
import { digest } from './security';
import { retireMemberTechnician } from './operations/technicians';

/**
 * Shared workspaces. Every account owns one workspace (its records, keyed by its user id)
 * and can add other accounts as members with a role. A browser session chooses which
 * workspace it acts in; requests then run as the owner for data access while audit
 * entries record the member who acted.
 */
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

export const MEMBER_LIMIT = 50;
export const INVITATION_LIMIT = 20;

const userColumns = 'u.id, u.email, u.name, u.created_at';
const toUser = (row: Record<string, unknown>): User => ({
  id: String(row.id),
  email: String(row.email),
  name: String(row.name),
  createdAt: String(row.created_at),
});
function owner(db: DatabaseSync, id: string) {
  const row = db
    .prepare(`SELECT ${userColumns} FROM users u WHERE u.id = ?`)
    .get(id);
  if (!row) throw notFound();
  return toUser(row);
}

export type ActingWorkspace = { owner: User; role: ActingRole };
/**
 * The workspace a session acts in. Removal takes effect on the next request: the session
 * falls back to its own workspace and the caller is told, rather than writing elsewhere.
 */
export function resolveWorkspace(
  db: DatabaseSync,
  actor: User,
  sessionToken: string
): ActingWorkspace {
  const selected = db
    .prepare('SELECT workspace_id FROM sessions WHERE token_hash = ?')
    .get(digest(sessionToken))?.workspace_id;
  if (selected === null || selected === undefined || selected === actor.id)
    return { owner: actor, role: 'owner' };
  const membership = db
    .prepare(
      'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?'
    )
    .get(String(selected), actor.id);
  if (!membership) {
    db.prepare(
      'UPDATE sessions SET workspace_id = NULL WHERE token_hash = ?'
    ).run(digest(sessionToken));
    throw new ApiError(
      403,
      'WORKSPACE_ACCESS_REVOKED',
      'You are no longer a member of that workspace. You are back in your own workspace.'
    );
  }
  const workspaceOwner = owner(db, String(selected));
  const requiresMfa = db
    .prepare('SELECT team_requires_mfa FROM users WHERE id = ?')
    .get(workspaceOwner.id)?.team_requires_mfa;
  if (Number(requiresMfa) === 1) {
    const enrolled = db
      .prepare('SELECT totp_enabled_at FROM users WHERE id = ?')
      .get(actor.id)?.totp_enabled_at;
    if (enrolled === null || enrolled === undefined)
      throw new ApiError(
        403,
        'MFA_ENROLLMENT_REQUIRED',
        `${workspaceOwner.name} requires two-factor authentication for members. Turn it on in your account settings.`
      );
  }
  return {
    owner: workspaceOwner,
    role: String(membership.role) as WorkspaceRole,
  };
}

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

/** Pending invitations someone created lapse when they lose the authority to invite. */
function revokeInvitationsBy(
  db: DatabaseSync,
  ownerId: string,
  creatorId: string,
  now: number
) {
  return Number(
    db
      .prepare(
        'UPDATE workspace_invitations SET revoked_at = ? WHERE workspace_id = ? AND created_by = ? AND accepted_at IS NULL AND revoked_at IS NULL'
      )
      .run(new Date(now).toISOString(), ownerId, creatorId).changes
  );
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

/** Admins manage members below admin; only the owner grants, changes or removes admins. */
function assertCanManage(
  actingRole: ActingRole,
  current: WorkspaceRole | null,
  next: WorkspaceRole | null
) {
  if (actingRole === 'owner') return;
  if (actingRole !== 'admin' || current === 'admin' || next === 'admin')
    throw new ApiError(
      403,
      'ROLE_FORBIDDEN',
      'Only the workspace owner can grant, change or remove admin access.'
    );
}

export function getTeam(db: DatabaseSync, ownerId: string, now = Date.now()) {
  return {
    owner: owner(db, ownerId),
    requireMfa:
      Number(
        db
          .prepare('SELECT team_requires_mfa FROM users WHERE id = ?')
          .get(ownerId)?.team_requires_mfa
      ) === 1,
    members: db
      .prepare(
        `SELECT ${userColumns}, m.role, m.created_at AS joined_at, u.totp_enabled_at FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at, u.id`
      )
      .all(ownerId)
      .map((row) => ({
        userId: String(row.id),
        name: String(row.name),
        email: String(row.email),
        role: String(row.role) as WorkspaceRole,
        joinedAt: String(row.joined_at),
        mfaEnabled: row.totp_enabled_at !== null,
      })),
    invitations: db
      .prepare(
        'SELECT i.id, i.role, i.created_at, i.expires_ms, u.name AS creator FROM workspace_invitations i JOIN users u ON u.id = i.created_by WHERE i.workspace_id = ? AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_ms > ? ORDER BY i.created_at'
      )
      .all(ownerId, now)
      .map((row) => ({
        id: String(row.id),
        role: String(row.role) as WorkspaceRole,
        createdAt: String(row.created_at),
        expiresAt: new Date(Number(row.expires_ms)).toISOString(),
        createdBy: String(row.creator),
      })),
  };
}

/** Create a one-time invitation. The code is returned once and stored as a hash. */
export function createInvitation(
  db: DatabaseSync,
  ownerId: string,
  actor: User,
  actingRole: ActingRole,
  input: z.infer<typeof invitationCreateSchema>,
  now = Date.now()
) {
  assertCanManage(actingRole, null, input.role);
  consumeLimits(
    db,
    ownerId,
    [{ scope: 'team-invite', maximum: 30, windowMs: 3600000 }],
    now
  );
  return transaction(db, () => {
    const pending = Number(
      db
        .prepare(
          'SELECT count(*) AS total FROM workspace_invitations WHERE workspace_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_ms > ?'
        )
        .get(ownerId, now)!.total
    );
    if (pending >= INVITATION_LIMIT)
      throw new ApiError(
        409,
        'INVITATION_LIMIT',
        `Revoke a pending invitation first. The limit is ${INVITATION_LIMIT}.`
      );
    const id = randomUUID();
    const code = 'fmi_' + randomBytes(24).toString('base64url');
    db.prepare(
      'INSERT INTO workspace_invitations (id, workspace_id, role, code_hash, created_by, created_at, expires_ms) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(
      id,
      ownerId,
      input.role,
      digest(code),
      actor.id,
      new Date(now).toISOString(),
      now + input.expiresInDays * 86400000
    );
    audit(
      db,
      ownerId,
      'team.invitation_created',
      id,
      { role: input.role },
      now
    );
    return {
      invitation: getTeam(db, ownerId, now).invitations.find(
        (item) => item.id === id
      )!,
      code,
    };
  });
}

export function revokeInvitation(
  db: DatabaseSync,
  ownerId: string,
  actingRole: ActingRole,
  id: string,
  now = Date.now()
) {
  transaction(db, () => {
    const row = db
      .prepare(
        'SELECT role FROM workspace_invitations WHERE id = ? AND workspace_id = ? AND accepted_at IS NULL AND revoked_at IS NULL'
      )
      .get(id, ownerId);
    if (!row) throw notFound();
    assertCanManage(actingRole, null, String(row.role) as WorkspaceRole);
    db.prepare(
      'UPDATE workspace_invitations SET revoked_at = ? WHERE id = ?'
    ).run(new Date(now).toISOString(), id);
    audit(db, ownerId, 'team.invitation_revoked', id, {}, now);
  });
  return { revoked: true };
}

/** Join a workspace with an invitation code. */
export function acceptInvitation(
  db: DatabaseSync,
  actor: User,
  code: string,
  now = Date.now()
) {
  consumeLimits(
    db,
    actor.id,
    [{ scope: 'team-accept', maximum: 10, windowMs: 3600000 }],
    now
  );
  return transaction(db, () => {
    const row = db
      .prepare(
        'SELECT id, workspace_id, role, created_by, expires_ms, accepted_at, revoked_at FROM workspace_invitations WHERE code_hash = ?'
      )
      .get(digest(code));
    // A code is only as good as its creator's authority today: an admin who was removed
    // or demoted cannot use (or hand out) codes they made earlier.
    const creatorStillAuthorized =
      row !== undefined &&
      (row.created_by === row.workspace_id ||
        db
          .prepare(
            "SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND role = 'admin'"
          )
          .get(String(row.workspace_id), String(row.created_by)) !== undefined);
    if (
      !row ||
      !creatorStillAuthorized ||
      row.accepted_at !== null ||
      row.revoked_at !== null ||
      Number(row.expires_ms) <= now
    )
      throw new ApiError(
        404,
        'INVITATION_INVALID',
        'This invitation code is not valid. It may have expired or already been used.'
      );
    const workspaceId = String(row.workspace_id);
    if (workspaceId === actor.id)
      throw new ApiError(
        409,
        'ALREADY_MEMBER',
        'You already own this workspace.'
      );
    if (
      db
        .prepare(
          'SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?'
        )
        .get(workspaceId, actor.id)
    )
      throw new ApiError(
        409,
        'ALREADY_MEMBER',
        'You are already a member of this workspace.'
      );
    const members = Number(
      db
        .prepare(
          'SELECT count(*) AS total FROM workspace_members WHERE workspace_id = ?'
        )
        .get(workspaceId)!.total
    );
    if (members >= MEMBER_LIMIT)
      throw new ApiError(
        409,
        'MEMBER_LIMIT',
        `This workspace already has ${MEMBER_LIMIT} members.`
      );
    const stamp = new Date(now).toISOString();
    db.prepare(
      'INSERT INTO workspace_members (workspace_id, user_id, role, invitation_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      workspaceId,
      actor.id,
      String(row.role),
      String(row.id),
      stamp,
      stamp
    );
    db.prepare(
      'UPDATE workspace_invitations SET accepted_by = ?, accepted_at = ? WHERE id = ?'
    ).run(actor.id, stamp, String(row.id));
    // Recorded in the workspace's log, attributed to the new member.
    runAsActor(actor.id, () =>
      audit(
        db,
        workspaceId,
        'team.member_joined',
        actor.id,
        { role: String(row.role) },
        now
      )
    );
    return membershipsFor(db, actor).items.find(
      (item) => item.workspaceId === workspaceId
    )!;
  });
}

export function changeMemberRole(
  db: DatabaseSync,
  ownerId: string,
  actingRole: ActingRole,
  memberId: string,
  role: WorkspaceRole,
  now = Date.now()
) {
  return transaction(db, () => {
    const row = db
      .prepare(
        'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?'
      )
      .get(ownerId, memberId);
    if (!row) throw notFound();
    assertCanManage(actingRole, String(row.role) as WorkspaceRole, role);
    db.prepare(
      'UPDATE workspace_members SET role = ?, updated_at = ? WHERE workspace_id = ? AND user_id = ?'
    ).run(role, new Date(now).toISOString(), ownerId, memberId);
    if (row.role === 'admin' && role !== 'admin')
      revokeInvitationsBy(db, ownerId, memberId, now);
    audit(
      db,
      ownerId,
      'team.member_role_changed',
      memberId,
      { from: String(row.role), to: role },
      now
    );
    return getTeam(db, ownerId, now).members.find(
      (member) => member.userId === memberId
    )!;
  });
}

/** Remove a member, or let a member leave. */
export function removeMember(
  db: DatabaseSync,
  ownerId: string,
  actingRole: ActingRole | 'self',
  memberId: string,
  now = Date.now()
) {
  transaction(db, () => {
    const row = db
      .prepare(
        'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?'
      )
      .get(ownerId, memberId);
    if (!row) throw notFound();
    if (actingRole !== 'self')
      assertCanManage(actingRole, String(row.role) as WorkspaceRole, null);
    db.prepare(
      'DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?'
    ).run(ownerId, memberId);
    revokeInvitationsBy(db, ownerId, memberId, now);
    retireMemberTechnician(db, ownerId, memberId, now);
    // A member who leaves returns to their own workspace at once. A removed member's
    // sessions keep the selection so their next request is refused and explained,
    // instead of silently writing to their own workspace.
    if (actingRole === 'self')
      db.prepare(
        'UPDATE sessions SET workspace_id = NULL WHERE user_id = ? AND workspace_id = ?'
      ).run(memberId, ownerId);
    audit(
      db,
      ownerId,
      actingRole === 'self' ? 'team.member_left' : 'team.member_removed',
      memberId,
      { role: String(row.role) },
      now
    );
  });
  return { removed: true };
}

export function updateTeamSettings(
  db: DatabaseSync,
  ownerId: string,
  input: z.infer<typeof teamSettingsSchema>,
  now = Date.now()
) {
  transaction(db, () => {
    db.prepare('UPDATE users SET team_requires_mfa = ? WHERE id = ?').run(
      input.requireMfa ? 1 : 0,
      ownerId
    );
    audit(
      db,
      ownerId,
      'team.settings_changed',
      ownerId,
      { requireMfa: input.requireMfa },
      now
    );
  });
  return getTeam(db, ownerId, now);
}

/** The workspaces an account can act in: its own and those it was invited to. */
export function membershipsFor(db: DatabaseSync, actor: User) {
  return {
    items: [
      {
        workspaceId: actor.id,
        ownerName: actor.name,
        ownerEmail: actor.email,
        role: 'owner' as ActingRole,
        joinedAt: actor.createdAt,
      },
      ...db
        .prepare(
          `SELECT ${userColumns}, m.role, m.created_at AS joined_at FROM workspace_members m JOIN users u ON u.id = m.workspace_id WHERE m.user_id = ? ORDER BY u.name COLLATE NOCASE, u.id`
        )
        .all(actor.id)
        .map((row) => ({
          workspaceId: String(row.id),
          ownerName: String(row.name),
          ownerEmail: String(row.email),
          role: String(row.role) as ActingRole,
          joinedAt: String(row.joined_at),
        })),
    ],
  };
}

/** Choose the workspace this browser session acts in. */
export function selectWorkspace(
  db: DatabaseSync,
  actor: User,
  sessionToken: string,
  workspaceId: string
) {
  const choice = membershipsFor(db, actor).items.find(
    (item) => item.workspaceId === workspaceId
  );
  if (!choice) throw notFound();
  db.prepare('UPDATE sessions SET workspace_id = ? WHERE token_hash = ?').run(
    workspaceId === actor.id ? null : workspaceId,
    digest(sessionToken)
  );
  return choice;
}
