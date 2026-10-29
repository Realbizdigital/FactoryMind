import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';
const directory = process.env.FACTORYMIND_BROWSER_DIRECTORY;
if (!directory)
  throw new Error('Use npm run test:e2e to provision isolated test storage.');
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 45000,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:9310',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node scripts/start.mjs',
    url: 'http://127.0.0.1:9310/api/ready',
    reuseExistingServer: false,
    timeout: 60000,
    env: {
      APP_ORIGIN: 'http://127.0.0.1:9310',
      PORT: '9310',
      HOSTNAME: '127.0.0.1',
      FACTORYMIND_DB_PATH: path.join(directory, 'browser.sqlite'),
      FACTORYMIND_REGISTRATION_TOKEN: 'browser-disposable-invitation-2026',
      FACTORYMIND_REGISTRATION_TOKEN_FILE: '',
    },
  },
});
