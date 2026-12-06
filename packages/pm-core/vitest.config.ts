import { defineConfig } from 'vitest/config';

// @bos/pm-core has no workspace dependencies, so no source aliases are needed.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // fast-check properties run thousands of cases; a loaded gate machine needs more than 5 s.
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      reporter: ['text-summary'],
      // NFR-5.18: today's level, measured by X-C19 and rounded down. Raise it when tests are added; never lower it.
      thresholds: { statements: 97, branches: 91, functions: 98, lines: 98 },
    },
  },
});
