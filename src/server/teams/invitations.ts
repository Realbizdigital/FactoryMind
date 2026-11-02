import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { User } from '../auth';
import { audit, runAsActor } from '../audit';
import { transaction } from '../database';
import { ApiError, notFound } from '../errors';
import { consumeLimits } from '../rate-limit';
import { digest } from '../security';
import type { ActingRole, WorkspaceRole } from './roles';
import { invitationCreateSchema } from './schemas';
import { assertCanManage, getTeam } from './team';
import { membershipsFor } from './workspaces';

export const MEMBER_LIMIT = 50;
export const INVITATION_LIMIT = 20;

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
