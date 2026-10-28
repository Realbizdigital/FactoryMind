import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    maxWorkers: 4,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    coverage: {
      provider: 'v8',
      include: [
        'src/lib/analysis-history.ts',
        'src/lib/capacity-plan.ts',
        'src/server/{auth,security,rate-limit,reports,operations,http,database,config,api,integration-tokens,telemetry-summary}.ts',
      ],
      thresholds: {
        'src/server/**': {
          lines: 80,
          branches: 70,
          functions: 80,
          statements: 80,
        },
        'src/lib/*.ts': {
          lines: 90,
          branches: 85,
          functions: 100,
          statements: 90,
        },
      },
    },
  },
});
