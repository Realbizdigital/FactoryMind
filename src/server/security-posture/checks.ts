import { SESSION_LIMIT } from '../auth';
import { WEBHOOK_DISABLE_AFTER } from '../operations';
import type { Facts, Named } from './facts';
import type { Severity } from './report';

const DAY = 86400000;
const UNUSED_TOKEN_DAYS = 30;
const EXPIRING_TOKEN_DAYS = 7;
/**
 * Write scopes that only add entries to a review queue. A shop-floor tablet that reports
 * problems needs `requests:write` and changes nothing until a planner accepts a request.
 */
const INTAKE_SCOPES = new Set(['requests:write']);
/** A token holding this many scopes is broad even when it only reads. */
const BROAD_TOKEN_SCOPES = 6;
const STALE_SECRET_DAYS = 180;
const STALE_INVITATION_DAYS = 7;
const NAMES_SHOWN = 5;

type Outcome = { count: number; detail: string; remediation: string };
type Check = {
  id: string;
  severity: Severity;
  title: string;
  /**
   * Facts about the owner's own sign-in security. The audit log withholds the owner's
   * session and two-factor events from admins, so these checks are not run for them:
   * neither a finding nor a pass would be theirs to see.
   */
  ownerOnly?: true;
  evaluate: (facts: Facts) => Outcome | null;
};

const counted = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;
function listed(names: string[]) {
  const shown = names.slice(0, NAMES_SHOWN).join(', ');
  return names.length > NAMES_SHOWN
    ? `${shown} and ${names.length - NAMES_SHOWN} more`
    : shown;
}
/** Admins cannot see the owner's tokens or webhooks elsewhere, so they get counts only. */
const ownerNames = (facts: Facts, items: Named[]) =>
  facts.ownerView ? ': ' + listed(items.map((item) => item.name)) : '';
const found = (count: number, outcome: Omit<Outcome, 'count'>) =>
  count ? { count, ...outcome } : null;

export const checks: Check[] = [
  {
    id: 'owner-mfa-off',
    severity: 'high',
    title: 'The workspace owner has no two-factor authentication',
    ownerOnly: true,
    evaluate: (facts) =>
      found(facts.ownerMfa ? 0 : 1, {
        detail:
          'A stolen password alone opens the account that owns every record, API token and webhook in this workspace.',
        remediation:
          'The owner turns on two-factor authentication under Sign-in security on the account page.',
      }),
  },
  {
    id: 'members-mfa-off',
    severity: 'medium',
    title: 'Members without two-factor authentication',
    evaluate: (facts) => {
      // With the requirement on, these members are refused until they enrol.
      const exposed = facts.teamRequiresMfa
        ? []
        : facts.members.filter((member) => !member.mfa);
      return found(exposed.length, {
        detail: `${counted(exposed.length, 'member signs', 'members sign')} in to this workspace with a password alone: ${listed(exposed.map((member) => member.name))}.`,
        remediation:
          'Ask each of them to turn on two-factor authentication under Sign-in security on their account page.',
      });
    },
  },
  {
    id: 'team-mfa-optional',
    severity: 'medium',
    title: 'Two-factor authentication is optional for members',
    evaluate: (facts) =>
      found(facts.teamRequiresMfa ? 0 : facts.members.length, {
        detail: `The workspace does not require a second factor, so its ${counted(facts.members.length, 'member', 'members')} and anyone who joins later can work here with a password alone.`,
        remediation:
          'The owner selects Require two-factor authentication for members in the Team panel. Members without it are refused in this workspace until they enrol, so tell them first.',
      }),
  },
  {
    id: 'tokens-unused',
    severity: 'low',
    title: `API tokens unused for ${UNUSED_TOKEN_DAYS} days`,
    evaluate: (facts) => {
      const idle = facts.tokens.filter(
        (token) => token.lastActiveMs <= facts.now - UNUSED_TOKEN_DAYS * DAY
      );
      return found(idle.length, {
        detail: `${counted(idle.length, 'active API token has', 'active API tokens have')} not been used for ${UNUSED_TOKEN_DAYS} days or more${ownerNames(facts, idle)}.`,
        remediation:
          'The owner revokes the tokens no integration needs any more under Integration API tokens.',
      });
    },
  },
  {
    id: 'tokens-broad',
    severity: 'medium',
    title: 'API tokens with write or broad access',
    evaluate: (facts) => {
      const broad = facts.tokens.filter(
        (token) =>
          !token.assetBound &&
          (token.scopes.some(
            (scope) => scope.endsWith(':write') && !INTAKE_SCOPES.has(scope)
          ) ||
            token.scopes.length >= BROAD_TOKEN_SCOPES)
      );
      return found(broad.length, {
        detail: `${counted(broad.length, 'active API token holds', 'active API tokens hold')} a write scope or ${BROAD_TOKEN_SCOPES} or more scopes for the whole workspace${ownerNames(facts, broad)}.`,
        remediation:
          'The owner creates replacements with only the scopes each integration uses (bound to one asset for a device), moves the integrations to them and revokes these tokens.',
      });
    },
  },
  {
    id: 'tokens-expiring',
    severity: 'low',
    title: `API tokens expiring within ${EXPIRING_TOKEN_DAYS} days`,
    evaluate: (facts) => {
      const expiring = facts.tokens.filter(
        (token) => token.expiresMs <= facts.now + EXPIRING_TOKEN_DAYS * DAY
      );
      return found(expiring.length, {
        detail: `${counted(expiring.length, 'active API token expires', 'active API tokens expire')} within ${EXPIRING_TOKEN_DAYS} days; integrations still relying on ${expiring.length === 1 ? 'it' : 'them'} will then be refused${ownerNames(facts, expiring)}.`,
        remediation:
          'The owner creates a replacement before the expiry, moves the integration to it and revokes the old token.',
      });
    },
  },
  {
    id: 'webhooks-disabled',
    severity: 'medium',
    title: 'Webhooks disabled after repeated failures',
    evaluate: (facts) => {
      const failed = facts.webhooks.filter(
        (hook) => !hook.enabled && hook.failureStreak >= WEBHOOK_DISABLE_AFTER
      );
      return found(failed.length, {
        detail: `${counted(failed.length, 'webhook was', 'webhooks were')} switched off after ${WEBHOOK_DISABLE_AFTER} failed deliveries in a row, so subscribed events are no longer delivered${ownerNames(facts, failed)}.`,
        remediation:
          'The owner checks the delivery log under Event webhooks, fixes the receiver, then enables the webhook again or deletes it.',
      });
    },
  },
  {
    id: 'webhook-secrets-stale',
    severity: 'low',
    title: `Webhook signing secrets older than ${STALE_SECRET_DAYS} days`,
    evaluate: (facts) => {
      // Rotation is not stored apart from other changes, so a webhook left untouched
      // this long has certainly kept its secret; an edit defers the finding.
      const stale = facts.webhooks.filter(
        (hook) => hook.changedMs <= facts.now - STALE_SECRET_DAYS * DAY
      );
      return found(stale.length, {
        detail: `${counted(stale.length, 'webhook has', 'webhooks have')} kept the same signing secret, with no other change, for ${STALE_SECRET_DAYS} days or more${ownerNames(facts, stale)}.`,
        remediation:
          'The owner uses Replace signing secret under Event webhooks and gives the receiver the new secret.',
      });
    },
  },
  {
    id: 'webhook-secrets-unreadable',
    severity: 'high',
    title: 'Webhook signing secrets the server cannot open',
    evaluate: (facts) => {
      const sealed = facts.webhooks.filter((hook) => !hook.readable);
      return found(sealed.length, {
        detail: `${counted(sealed.length, 'webhook signing secret does', 'webhook signing secrets do')} not open with the server's encryption keys, so every delivery fails${ownerNames(facts, sealed)}.`,
        remediation:
          'Ask the server operator to restore the key the secrets were sealed with (FACTORYMIND_ENCRYPTION_KEY, or FACTORYMIND_ENCRYPTION_PREVIOUS_KEY during a rotation). If the key is lost, the owner replaces each signing secret and gives the receiver the new one.',
      });
    },
  },
  {
    id: 'secrets-unencrypted',
    severity: 'medium',
    title: 'Stored secrets are not encrypted at rest',
    evaluate: (facts) => {
      // Admins are not told about the owner's two-factor seeds, only the webhooks'.
      const secrets = facts.ownerView
        ? counted(
            facts.plainSecrets,
            'two-factor seed or webhook signing secret of this workspace is',
            'two-factor seeds and webhook signing secrets of this workspace are'
          )
        : counted(
            facts.plainSecrets,
            'webhook signing secret of this workspace is',
            'webhook signing secrets of this workspace are'
          );
      return found(
        facts.plainSecrets,
        facts.encryption
          ? {
              detail: `${secrets} still stored in plain text from before the encryption key was configured.`,
              remediation:
                'Ask the server operator to run npm run db:encrypt-secrets, which seals every stored value with the configured key.',
            }
          : {
              detail: `The server has no usable encryption key, so ${secrets} stored in plain text and readable from any copy of the database or its backups.`,
              remediation:
                'Ask the server operator to set FACTORYMIND_ENCRYPTION_KEY (32 random bytes, stored apart from database backups), restart, and run npm run db:encrypt-secrets to seal the values already stored.',
            }
      );
    },
  },
  {
    id: 'invitations-stale',
    severity: 'low',
    title: `Invitations pending for more than ${STALE_INVITATION_DAYS} days`,
    evaluate: (facts) => {
      const waiting = facts.invitations.filter(
        (invitation) =>
          invitation.createdMs < facts.now - STALE_INVITATION_DAYS * DAY
      ).length;
      return found(waiting, {
        detail: `${counted(waiting, 'invitation code has', 'invitation codes have')} been waiting for more than ${STALE_INVITATION_DAYS} days; whoever holds one can still join with its role until it expires.`,
        remediation:
          'Revoke the invitations nobody is still expected to accept in the Team panel, and create a new one when the person is ready.',
      });
    },
  },
  {
    id: 'invitations-admin',
    severity: 'medium',
    title: 'Pending admin invitations',
    evaluate: (facts) => {
      const admins = facts.invitations.filter(
        (invitation) => invitation.role === 'admin'
      ).length;
      return found(admins, {
        detail: `${counted(admins, 'pending invitation grants', 'pending invitations grant')} the admin role, which manages members and every workspace record.`,
        remediation:
          'The owner confirms each admin invitation is still intended and revokes the rest in the Team panel. Inviting at a lower role and promoting after joining keeps admin codes out of circulation.',
      });
    },
  },
  {
    id: 'owner-sessions-many',
    severity: 'low',
    title: 'The owner is signed in on many devices',
    ownerOnly: true,
    evaluate: (facts) =>
      // Sign-in keeps at most SESSION_LIMIT sessions, so reaching it is the signal.
      found(facts.sessions >= SESSION_LIMIT ? facts.sessions : 0, {
        detail: `The owner has ${facts.sessions} active sessions, the most an account keeps, so each new sign-in silently ends the oldest.`,
        remediation:
          'The owner reviews Signed-in browsers under Sign-in security and signs out every device they do not recognize or no longer use.',
      }),
  },
  {
    id: 'audit-unchained',
    severity: 'low',
    title: 'Audit events outside the hash chain',
    evaluate: (facts) =>
      found(facts.unchainedEvents, {
        detail: `${counted(facts.unchainedEvents, 'audit event was', 'audit events were')} recorded before the tamper-evident hash chain existed, so verification cannot vouch for ${facts.unchainedEvents === 1 ? 'it' : 'them'}.`,
        remediation:
          'Ask the server operator to prune audit history older than your retention period with npm run db:prune -- DAYS, after a backup. These oldest events are removed first.',
      }),
  },
];
/** Stable identifiers of every check, in report order. */
export const postureCheckIds = checks.map((check) => check.id);
