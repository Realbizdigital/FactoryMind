import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { audit } from '../audit';
import { transaction } from '../database';
import { notFound } from '../errors';
import { retireMemberTechnician } from '../operations/technicians';
import type { ActingRole, WorkspaceRole } from './roles';
import { teamSettingsSchema } from './schemas';
import { assertCanManage, getTeam, revokeInvitationsBy } from './team';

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
