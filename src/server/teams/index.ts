/**
 * Shared workspaces. Every account owns one workspace (its records, keyed by its user id)
 * and can add other accounts as members with a role. A browser session chooses which
 * workspace it acts in; requests then run as the owner for data access while audit
 * entries record the member who acted.
 */
export {
  workspaceRoles,
  type WorkspaceRole,
  type ActingRole,
  roleScopes,
  roleAllows,
  PERSONAL_AUDIT_EVENTS,
  type AuditView,
  auditView,
} from './roles';
export {
  type ActingWorkspace,
  resolveWorkspace,
  membershipsFor,
  selectWorkspace,
} from './workspaces';
export {
  invitationCreateSchema,
  invitationAcceptSchema,
  memberPatchSchema,
  teamSettingsSchema,
  activeWorkspaceSchema,
} from './schemas';
export { getTeam } from './team';
export {
  MEMBER_LIMIT,
  INVITATION_LIMIT,
  createInvitation,
  revokeInvitation,
  acceptInvitation,
} from './invitations';
export { changeMemberRole, removeMember, updateTeamSettings } from './members';
