import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { secretValue } from './secrets';

/**
 * Encryption at rest for secrets the server must read back (TOTP seeds, webhook signing
 * secrets). AES-256-GCM with a random 96-bit nonce per value; the owning record is bound
 * in as additional authenticated data, so a ciphertext copied onto another account or
 * webhook fails to open. Stored form: `enc:v1:<key id>:<nonce>:<ciphertext+tag>`.
 *
 * Without a configured key, values are stored as before (plain) and still read; with a
 * key, new values are sealed and `db:encrypt-secrets` seals or re-keys existing ones. A
 * previous key can be configured during rotation so older values stay readable.
 */
const PREFIX = 'enc:v1:';
type Key = { id: string; bytes: Buffer };
export type KeyRing = { current: Key | null; previous: Key | null };

function parseKey(text: string, name: string): Key {
  const bytes = /^[0-9a-f]{64}$/i.test(text)
    ? Buffer.from(text, 'hex')
    : Buffer.from(text, 'base64');
  if (bytes.length !== 32)
    throw new Error(
      `${name} must be 32 random bytes, written as 64 hex characters or base64.`
    );
  return {
    id: createHash('sha256').update(bytes).digest('hex').slice(0, 8),
    bytes,
  };
}

/** Read the key ring from FACTORYMIND_ENCRYPTION_KEY and its _PREVIOUS_ partner (or _FILE). */
export function loadKeyRing(
  environment: Record<string, string | undefined> = process.env
): KeyRing {
  const current = secretValue('FACTORYMIND_ENCRYPTION_KEY', environment);
  const previous = secretValue(
    'FACTORYMIND_ENCRYPTION_PREVIOUS_KEY',
    environment
  );
  if (previous && !current)
    throw new Error(
      'FACTORYMIND_ENCRYPTION_PREVIOUS_KEY needs FACTORYMIND_ENCRYPTION_KEY.'
    );
  return {
    current: current ? parseKey(current, 'FACTORYMIND_ENCRYPTION_KEY') : null,
    previous: previous
      ? parseKey(previous, 'FACTORYMIND_ENCRYPTION_PREVIOUS_KEY')
      : null,
  };
}

let ring: KeyRing | undefined;
/** The process key ring, read once. */
export function keyRing() {
  return (ring ??= loadKeyRing());
}
/** Replace the process key ring (tests, or after rotation in a long-running tool). */
export function useKeyRing(next: KeyRing | undefined) {
  ring = next;
}

export const isSealed = (stored: string) => stored.startsWith(PREFIX);
export const sealedKeyId = (stored: string) =>
  isSealed(stored) ? stored.slice(PREFIX.length).split(':')[0] : null;

/** Encrypt `plain` for the record named by `context`, when a key is configured. */
export function sealSecret(
  plain: string,
  context: string,
  keys: KeyRing = keyRing()
) {
  if (!keys.current) return plain;
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keys.current.bytes, nonce);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([
    cipher.update(plain, 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return `${PREFIX}${keys.current.id}:${nonce.toString('base64url')}:${body.toString('base64url')}`;
}

/** Decrypt a stored value for `context`; plain legacy values pass through unchanged. */
export function openSecret(
  stored: string,
  context: string,
  keys: KeyRing = keyRing()
) {
  if (!isSealed(stored)) return stored;
  const [id, nonce, body] = stored.slice(PREFIX.length).split(':');
  const key = [keys.current, keys.previous].find((entry) => entry?.id === id);
  if (!key)
    throw new Error(
      `A stored secret is encrypted with key ${id}, which is not configured.`
    );
  const data = Buffer.from(body ?? '', 'base64url');
  if (data.length < 16) throw new Error('A stored secret is malformed.');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key.bytes,
    Buffer.from(nonce ?? '', 'base64url')
  );
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(data.subarray(data.length - 16));
  try {
    return Buffer.concat([
      decipher.update(data.subarray(0, data.length - 16)),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new Error(
      'A stored secret failed authentication: it was altered or belongs to another record.'
    );
  }
}

/** Contexts that bind each encrypted column to its owning record. */
export const totpContext = (userId: string) => 'totp:' + userId;
export const webhookContext = (webhookId: string) => 'webhook:' + webhookId;

type SealedColumn = {
  table: 'users' | 'webhooks';
  column: string;
  context: (id: string) => string;
};
const sealedColumns: SealedColumn[] = [
  { table: 'users', column: 'totp_secret', context: totpContext },
  { table: 'users', column: 'totp_pending_secret', context: totpContext },
  { table: 'webhooks', column: 'secret', context: webhookContext },
];

/**
 * Seal every stored secret with the current key: plain values from before encryption was
 * configured and values sealed with the previous key during rotation. Runs in one
 * transaction and changes nothing if any value cannot be opened.
 */
export function sealStoredSecrets(
  db: import('node:sqlite').DatabaseSync,
  keys: KeyRing = keyRing()
) {
  if (!keys.current)
    throw new Error('Set FACTORYMIND_ENCRYPTION_KEY before sealing secrets.');
  const counts = { sealed: 0, rekeyed: 0, unchanged: 0 };
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const target of sealedColumns) {
      const rows = db
        .prepare(
          `SELECT id, ${target.column} AS value FROM ${target.table} WHERE ${target.column} IS NOT NULL`
        )
        .all();
      const update = db.prepare(
        `UPDATE ${target.table} SET ${target.column} = ? WHERE id = ?`
      );
      for (const row of rows) {
        const stored = String(row.value);
        if (sealedKeyId(stored) === keys.current.id) {
          counts.unchanged += 1;
          continue;
        }
        const context = target.context(String(row.id));
        const plain = openSecret(stored, context, keys);
        update.run(sealSecret(plain, context, keys), String(row.id));
        counts[isSealed(stored) ? 'rekeyed' : 'sealed'] += 1;
      }
    }
    db.exec('COMMIT');
    return counts;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** How many stored secrets are plain, or sealed with a key that is not configured. */
export function secretHealth(
  db: import('node:sqlite').DatabaseSync,
  keys: KeyRing = keyRing()
) {
  const known = [keys.current?.id, keys.previous?.id].filter(Boolean);
  let plain = 0;
  let unreadable = 0;
  for (const target of sealedColumns)
    for (const row of db
      .prepare(
        `SELECT ${target.column} AS value FROM ${target.table} WHERE ${target.column} IS NOT NULL`
      )
      .all()) {
      const id = sealedKeyId(String(row.value));
      if (id === null) plain += 1;
      else if (!known.includes(id)) unreadable += 1;
    }
  return { encryption: Boolean(keys.current), plain, unreadable };
}
