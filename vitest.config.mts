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
        'src/app/actions/factory.ts',
        'src/lib/analysis-history.ts',
        'src/lib/capacity-plan.ts',
        'src/hooks/use-live-analysis.ts',
        'src/server/{auth,security,rate-limit,reports,operations,http,database,config,analysis-access,ai-api,api}.ts',
      ],
      thresholds: {
        'src/server/**': {
          lines: 80,
          branches: 70,
          functions: 80,
          statements: 80,
        },
        'src/app/actions/factory.ts': {
          lines: 85,
          branches: 80,
          functions: 100,
          statements: 85,
        },
        'src/lib/*.ts': {
          lines: 90,
          branches: 85,
          functions: 100,
          statements: 90,
        },
        'src/hooks/use-live-analysis.ts': {
          lines: 80,
          branches: 65,
          functions: 80,
          statements: 80,
        },
      },
    },
  },
});
