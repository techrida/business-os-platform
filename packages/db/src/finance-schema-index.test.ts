import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

// The 20 empty Finance schema files (F00): each exists and the package index exports it, so no later Finance unit
// edits packages/db/src/index.ts.
const FINANCE_SCHEMA_FILES = [
  'gl',
  'gl-config',
  'gl-rules',
  'gl-runs',
  'gl-manual',
  'gl-opening',
  'gl-close',
  'gl-reports',
  'payouts',
  'payout-batches',
  'bank',
  'bank-statements',
  'bank-reconciliations',
  'tax',
  'fx',
  'assets',
  'assets-depreciation',
  'payroll',
  'payroll-salaries',
  'payroll-runs',
];

describe('Finance schema files (F00)', () => {
  it('exports every empty Finance schema file from the package index', () => {
    const index = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    for (const name of FINANCE_SCHEMA_FILES) {
      expect(index, name).toContain(`export * from './schema/${name}.js';`);
      expect(existsSync(new URL(`./schema/${name}.ts`, import.meta.url)), name).toBe(true);
    }
  });
});
