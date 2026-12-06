import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      reporter: ['text-summary'],
      // NFR-5.18: today's level, measured by X-C19 and rounded down. Raise it when tests are added; never lower it.
      thresholds: { statements: 75, branches: 79, functions: 65, lines: 75 },
    },
  },
});
