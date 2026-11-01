import { config } from 'dotenv';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { databasePath } from '../src/server/config';
import { getDatabase, migrations, pruneDatabase } from '../src/server/database';
import { operatorResetMfa } from '../src/server/mfa';
config({ path: '.env.local', quiet: true });
config({ quiet: true });
const command = process.argv[2] || 'migrate';
try {
  const supported =
    'Supported commands: migrate, integrity, backup, prune, reset-mfa.';
  if (
    !['migrate', 'integrity', 'backup', 'prune', 'reset-mfa'].includes(command)
  )
    throw new Error(supported);
  const db =
    command === 'integrity'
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
  } else throw new Error(supported);
  db.close();
} catch (error) {
  console.error(
    error instanceof Error ? error.message : 'Database operation failed.'
  );
  process.exitCode = 1;
}
