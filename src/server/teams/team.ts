import type { DatabaseSync } from 'node:sqlite';
import { ApiError } from '../errors';
import type { ActingRole, WorkspaceRole } from './roles';
import { owner, userColumns } from './workspaces';

/** Pending invitations someone created lapse when they lose the authority to invite. */
export function revokeInvitationsBy(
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

/** Admins manage members below admin; only the owner grants, changes or removes admins. */
export function assertCanManage(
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
