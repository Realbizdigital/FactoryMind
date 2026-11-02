import assert from 'node:assert/strict';
import { copyFile } from 'node:fs/promises';
import path from 'node:path';
import {
  directory,
  env,
  exec,
  external,
  request,
  root,
  start,
  stop,
} from './harness.mjs';

/** Backup, integrity check and restore of the database, then token revocation. */
export async function checkPersistence({ id, issued, bearer, batch }) {
  if (!external) {
    await stop();
    const backup = path.join(directory, 'backup.sqlite');
    await exec(
      process.execPath,
      ['.next/standalone/database-cli.mjs', 'backup', backup],
      { cwd: root, env, windowsHide: true }
    );
    const restored = path.join(directory, 'restored.sqlite');
    await copyFile(backup, restored);
    env.FACTORYMIND_DB_PATH = restored;
    const integrity = await exec(
      process.execPath,
      ['.next/standalone/database-cli.mjs', 'integrity'],
      { cwd: root, env, windowsHide: true }
    );
    assert.match(integrity.stdout, /ok/);
    await start();
    assert.equal((await request('/reports')).data.total, 1);
    assert.equal((await request('/alerts')).data.total, 1);
    assert.equal(
      (await request('/work-orders')).data.items[0].status,
      'in_progress'
    );
    assert.equal(
      (
        await request(`/assets/${id}/telemetry`, {
          method: 'POST',
          bearer,
          body: batch,
        })
      ).data.replayed,
      true
    );
  }
  assert.equal(
    (
      await request('/auth/tokens/' + issued.data.token.id, {
        method: 'DELETE',
      })
    ).response.status,
    200
  );
  assert.equal((await request('/assets', { bearer })).response.status, 401);
}
