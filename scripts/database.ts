import { config } from 'dotenv';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { databasePath } from '../src/server/config';
import { getDatabase, migrations, pruneDatabase } from '../src/server/database';
import { operatorResetMfa } from '../src/server/mfa';
import { verifyAuditChain } from '../src/server/audit';
import { sealStoredSecrets } from '../src/server/secret-box';
config({ path: '.env.local', quiet: true });
config({ quiet: true });
const command = process.argv[2] || 'migrate';
const commands = [
  'migrate',
  'integrity',
  'backup',
  'prune',
  'reset-mfa',
  'verify-audit',
  'encrypt-secrets',
];
try {
  const supported = `Supported commands: ${commands.join(', ')}.`;
  if (!commands.includes(command)) throw new Error(supported);
  const db =
    command === 'integrity' || command === 'verify-audit'
      ? new DatabaseSync(databasePath(), { readOnly: true })
      : getDatabase();
  if (command === 'migrate')
    console.log(
      JSON.stringify({
        schemaVersion: migrations.at(-1)!.version,
        status: 'ready',
      })
    );
  else if (command === 'integrity') {
    const checks = db.prepare('PRAGMA integrity_check').all();
    const foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
    console.log(JSON.stringify({ integrity: checks, foreignKeys }));
    if (
      checks.some((row) => row.integrity_check !== 'ok') ||
      foreignKeys.length > 0
    )
      process.exitCode = 1;
  } else if (command === 'backup') {
    if (!process.argv[3])
      throw new Error(
        'Provide a new backup filename: npm run db:backup -- ./backups/snapshot.sqlite'
      );
    const target = path.resolve(process.argv[3]);
    mkdirSync(path.dirname(target), { recursive: true });
    db.prepare('VACUUM INTO ?').run(target);
    console.log(JSON.stringify({ status: 'backed_up', path: target }));
  } else if (command === 'prune') {
    const days = Number(process.argv[3] || 90);
    if (!Number.isInteger(days) || days < 1 || days > 3650)
      throw new Error('Retention days must be an integer from 1 to 3650.');
    console.log(JSON.stringify(pruneDatabase(db, Date.now(), days)));
  } else if (command === 'reset-mfa') {
    if (!process.argv[3])
      throw new Error(
        'Provide the account email: npm run db:reset-mfa -- person@example.com'
      );
    console.log(JSON.stringify(operatorResetMfa(db, process.argv[3])));
  } else if (command === 'encrypt-secrets') {
    // Seals plain secrets and re-keys ones sealed with the previous key.
    console.log(JSON.stringify({ status: 'sealed', ...sealStoredSecrets(db) }));
  } else if (command === 'verify-audit') {
    // Read-only: one line per account, failing when any chain is broken.
    const accounts = db
      .prepare('SELECT id, email FROM users ORDER BY created_at, id')
      .all();
    let broken = 0;
    for (const account of accounts) {
      const result = verifyAuditChain(db, String(account.id));
      if (!result.verified) broken += 1;
      console.log(JSON.stringify({ account: account.email, ...result }));
    }
    console.log(JSON.stringify({ accounts: accounts.length, broken }));
    if (broken) process.exitCode = 1;
  } else throw new Error(supported);
  db.close();
} catch (error) {
  console.error(
    error instanceof Error ? error.message : 'Database operation failed.'
  );
  process.exitCode = 1;
}
