import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    maxWorkers: 4,
    // Real scrypt and filesystem integration cases must tolerate slower CI hosts.
    testTimeout: 15000,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    coverage: {
      provider: 'v8',
      include: [
        'src/server/**/*.ts',
        'src/lib/**/*.ts',
        'src/components/dashboard/**/*.tsx',
        'src/app/api/**/route.ts',
        'src/app/error.tsx',
      ],
      exclude: [
        '**/*.test.*',
        // Fixtures shared by the test suites next to them.
        '**/*.fixtures.{ts,tsx}',
        'src/lib/placeholder-images.ts',
      ],
      reporter: ['text', 'json-summary', 'lcov'],
      thresholds: {
        lines: 90,
        statements: 90,
        branches: 80,
        functions: 90,
        'src/components/dashboard/**': {
          lines: 85,
          statements: 85,
          branches: 70,
          functions: 80,
        },
        'src/server/**': {
          lines: 90,
          branches: 80,
          functions: 95,
          statements: 90,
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
