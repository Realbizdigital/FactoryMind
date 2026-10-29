// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
it('provides a default isolated single-service stack without requiring an env file', () => {
  const compose = parse(readFileSync('docker-compose.yml', 'utf8'));
  const app = compose.services.factorymind;
  expect(app.ports).toEqual(['${FACTORYMIND_PORT:-9002}:3000']);
  expect(app.env_file).toEqual([{ path: '.env.local', required: false }]);
  expect(app.environment.FACTORYMIND_DB_PATH).toBe(
    '/app/data/factorymind.sqlite'
  );
  expect(app.volumes).toContain('factorymind-data:/app/data');
  expect(app.healthcheck.test.join(' ')).toContain('/api/ready');
  expect(app.cap_drop).toContain('ALL');
});
it('mounts a registration secret only in the explicit secrets overlay', () => {
  const compose = parse(readFileSync('docker-compose.secrets.yml', 'utf8'));
  expect(
    compose.services.factorymind.environment.FACTORYMIND_REGISTRATION_TOKEN
  ).toBe('');
  expect(
    compose.services.factorymind.environment.FACTORYMIND_REGISTRATION_TOKEN_FILE
  ).toBe('/run/secrets/registration_token');
  expect(compose.services.factorymind.secrets).toContain('registration_token');
  expect(compose.secrets.registration_token.file).toContain(
    'FACTORYMIND_REGISTRATION_SECRET_PATH'
  );
});
