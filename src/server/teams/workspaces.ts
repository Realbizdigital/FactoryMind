import type { DatabaseSync } from 'node:sqlite';
import type { User } from '../auth';
import { ApiError, notFound } from '../errors';
import { digest } from '../security';
import type { ActingRole, WorkspaceRole } from './roles';

export const userColumns = 'u.id, u.email, u.name, u.created_at';
const toUser = (row: Record<string, unknown>): User => ({
  id: String(row.id),
  email: String(row.email),
  name: String(row.name),
  createdAt: String(row.created_at),
});
export function owner(db: DatabaseSync, id: string) {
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
