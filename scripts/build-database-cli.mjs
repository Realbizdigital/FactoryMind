import { build } from 'esbuild';
import { copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
const require = createRequire(import.meta.url);
await build({
  entryPoints: ['scripts/database.ts'],
  outfile: '.next/standalone/database-cli.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22.13',
  format: 'esm',
  banner: {
    js: "import { createRequire as maintenanceRequire } from 'node:module'; const require = maintenanceRequire(import.meta.url);",
  },
  legalComments: 'eof',
});
copyFileSync(
  path.join(path.dirname(require.resolve('dotenv/package.json')), 'LICENSE'),
  '.next/standalone/database-cli.LICENSE'
);
console.log('Bundled database maintenance CLI for the standalone runtime.');
