import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

// @bos/locale exports its TypeScript source through the `bos-source` condition for tsc.
// Vitest gets the same source through an explicit alias, so tests need no `dist` build.
const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@bos/locale': source('../locale/src/index.ts'),
    },
  },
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
      thresholds: { statements: 99, branches: 98, functions: 100, lines: 100 },
    },
  },
});
