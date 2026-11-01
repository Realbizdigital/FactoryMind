import type { DatabaseSync } from 'node:sqlite';
import { SESSION_LIMIT } from './auth';
import { TOKEN_LIMIT } from './integration-tokens';
import { WEBHOOK_DISABLE_AFTER, WEBHOOK_LIMIT } from './operations';
import {
  isSealed,
  keyRing,
  openSecret,
  webhookContext,
  type KeyRing,
} from './secret-box';
import { INVITATION_LIMIT, MEMBER_LIMIT, type ActingRole } from './teams';

/**
 * A read-only security review of one workspace: what to fix, ranked, with the remedy.
 * Every check reads rows bounded by the account caps (members, tokens, webhooks,
 * invitations) or counts through an index, so a report costs a handful of small queries.
 */
const severities = ['critical', 'high', 'medium', 'low'] as const;
export type Severity = (typeof severities)[number];
export type PostureFinding = {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  count: number;
  remediation: string;
};
export type PostureGrade = 'A' | 'B' | 'C' | 'D' | 'F';
export type PostureReport = {
  score: number;
  grade: PostureGrade;
  checkedAt: string;
  findings: PostureFinding[];
  passed: string[];
};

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

/** Points each finding costs, and the most one severity can cost in total. */
const PENALTIES: Record<Severity, { each: number; cap: number }> = {
  critical: { each: 40, cap: 80 },
  high: { each: 20, cap: 40 },
  medium: { each: 10, cap: 30 },
  low: { each: 3, cap: 10 },
};
const GRADES: [number, PostureGrade][] = [
  [90, 'A'],
  [75, 'B'],
  [60, 'C'],
  [40, 'D'],
];

type Named = { name: string };
type Facts = {
  now: number;
  /** The owner's tokens and webhooks are named, and two-factor seeds counted, for the owner only. */
  ownerView: boolean;
  ownerMfa: boolean;
  teamRequiresMfa: boolean;
  members: (Named & { mfa: boolean })[];
  tokens: (Named & {
    scopes: string[];
    assetBound: boolean;
    lastActiveMs: number;
    expiresMs: number;
  })[];
  webhooks: (Named & {
    enabled: boolean;
    failureStreak: number;
    changedMs: number;
    readable: boolean;
  })[];
  encryption: boolean;
  plainSecrets: number;
  invitations: { role: string; createdMs: number }[];
  sessions: number;
  unchainedEvents: number;
};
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

const checks: Check[] = [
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

const NO_KEYS: KeyRing = { current: null, previous: null };
/** The configured keys; an invalid configuration (logged at startup) counts as none. */
function usableKeys() {
  try {
    return keyRing();
  } catch {
    return NO_KEYS;
  }
}
/** Whether a stored secret opens; the opened value is discarded at once. */
function opens(stored: string, context: string, keys: KeyRing) {
  try {
    openSecret(stored, context, keys);
    return true;
  } catch {
    return false;
  }
}

function readFacts(
  db: DatabaseSync,
  ownerId: string,
  ownerView: boolean,
  now: number
): Facts {
  const keys = usableKeys();
  const owner = db
    .prepare(
      'SELECT totp_enabled_at, team_requires_mfa, totp_secret, totp_pending_secret FROM users WHERE id = ?'
    )
    .get(ownerId)!;
  const webhooks = db
    .prepare(
      'SELECT id, name, secret, enabled, failure_streak, updated_at FROM webhooks WHERE user_id = ? ORDER BY created_at, id LIMIT ?'
    )
    .all(ownerId, WEBHOOK_LIMIT);
  const storedSecrets = [
    ...(ownerView ? [owner.totp_secret, owner.totp_pending_secret] : []),
    ...webhooks.map((row) => row.secret),
  ].filter((value) => value !== null);
  return {
    now,
    ownerView,
    ownerMfa: owner.totp_enabled_at !== null,
    teamRequiresMfa: Number(owner.team_requires_mfa) === 1,
    members: db
      .prepare(
        'SELECT u.name, u.totp_enabled_at FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at, u.id LIMIT ?'
      )
      .all(ownerId, MEMBER_LIMIT)
      .map((row) => ({
        name: String(row.name),
        mfa: row.totp_enabled_at !== null,
      })),
    tokens: db
      .prepare(
        'SELECT name, scopes_json, asset_id, created_ms, expires_ms, last_used_ms FROM api_tokens WHERE user_id = ? AND revoked_ms IS NULL AND expires_ms > ? ORDER BY created_ms, id LIMIT ?'
      )
      .all(ownerId, now, TOKEN_LIMIT)
      .map((row) => ({
        name: String(row.name),
        scopes: JSON.parse(String(row.scopes_json)) as string[],
        assetBound: row.asset_id !== null,
        lastActiveMs: Number(row.last_used_ms ?? row.created_ms),
        expiresMs: Number(row.expires_ms),
      })),
    webhooks: webhooks.map((row) => ({
      name: String(row.name),
      enabled: Number(row.enabled) === 1,
      failureStreak: Number(row.failure_streak),
      changedMs: Date.parse(String(row.updated_at)),
      readable: opens(String(row.secret), webhookContext(String(row.id)), keys),
    })),
    encryption: keys.current !== null,
    plainSecrets: storedSecrets.filter((value) => !isSealed(String(value)))
      .length,
    invitations: db
      .prepare(
        'SELECT role, created_at FROM workspace_invitations WHERE workspace_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_ms > ? ORDER BY created_at LIMIT ?'
      )
      .all(ownerId, now, INVITATION_LIMIT)
      .map((row) => ({
        role: String(row.role),
        createdMs: Date.parse(String(row.created_at)),
      })),
    sessions: Number(
      db
        .prepare(
          'SELECT count(*) AS total FROM sessions WHERE user_id = ? AND expires_ms > ?'
        )
        .get(ownerId, now)!.total
    ),
    // Events from before the chain predate every chained one, so the count walks only
    // that old range of the date index instead of the whole history.
    unchainedEvents: Number(
      db
        .prepare(
          "SELECT count(*) AS total FROM audit_events WHERE user_id = ? AND seq IS NULL AND created_at <= coalesce((SELECT created_at FROM audit_events WHERE user_id = ? AND seq IS NOT NULL ORDER BY seq LIMIT 1), '9999')"
        )
        .get(ownerId, ownerId)!.total
    ),
  };
}

/** 100 less each finding's penalty, with every severity's total capped. */
export function postureScore(findings: { severity: Severity }[]) {
  const penalty = severities.reduce((total, severity) => {
    const { each, cap } = PENALTIES[severity];
    const count = findings.filter(
      (finding) => finding.severity === severity
    ).length;
    return total + Math.min(cap, each * count);
  }, 0);
  return Math.max(0, 100 - penalty);
}
export function postureGrade(score: number): PostureGrade {
  return GRADES.find(([minimum]) => score >= minimum)?.[1] ?? 'F';
}

/**
 * Review the workspace owned by `ownerId` for its owner or an admin. Findings are ranked
 * by severity, then by how many things they affect; `passed` lists the clean checks. An
 * admin's report leaves out the owner-only checks and the owner's two-factor seeds.
 */
export function securityPosture(
  db: DatabaseSync,
  ownerId: string,
  role: ActingRole,
  now = Date.now()
): PostureReport {
  const facts = readFacts(db, ownerId, role === 'owner', now);
  const findings: PostureFinding[] = [];
  const passed: string[] = [];
  for (const check of checks) {
    if (check.ownerOnly && role !== 'owner') continue;
    const outcome = check.evaluate(facts);
    if (outcome)
      findings.push({
        id: check.id,
        severity: check.severity,
        title: check.title,
        ...outcome,
      });
    else passed.push(check.id);
  }
  findings.sort(
    (a, b) =>
      severities.indexOf(a.severity) - severities.indexOf(b.severity) ||
      b.count - a.count
  );
  const score = postureScore(findings);
  return {
    score,
    grade: postureGrade(score),
    checkedAt: new Date(now).toISOString(),
    findings,
    passed,
  };
}
