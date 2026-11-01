import { cpSync, existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { config } from 'dotenv';
config({ path: '.env.local', quiet: true });
config({ quiet: true });
const root = process.cwd();
const server = path.join(root, '.next/standalone/server.js');
if (!existsSync(server)) throw new Error('Run npm run build before npm start.');
process.env.FACTORYMIND_DB_PATH = path.resolve(
  process.env.FACTORYMIND_DB_PATH || './data/factorymind.sqlite'
);
cpSync(
  path.join(root, '.next/static'),
  path.join(root, '.next/standalone/.next/static'),
  { recursive: true }
);
if (existsSync(path.join(root, 'public')))
  cpSync(
    path.join(root, 'public'),
    path.join(root, '.next/standalone/public'),
    { recursive: true }
  );
await import(pathToFileURL(server).href);
