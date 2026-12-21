// The Drizzle schema of 0560_payout_batches (src/schema/payout-batches.ts) must describe the SQL: the same table
// and columns, foreign keys (name, columns, parent table and parent columns), unique keys and indexes (name and
// columns) and checks (name only), and the same allow-lists as the exported catalogues. No database needed: this
// reads the migration file. A copy of payouts-schema.test.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/payout-batches-schema.test.ts
import { readFileSync } from 'node:fs';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { PAYOUT_BATCH_STATUSES, payoutBatches } from './schema/payout-batches.js';
import {
  drizzleShape,
  emptyTableShape,
  parseSql,
  sortedTableShape,
} from './testing/schema-shape.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0560_payout_batches.sql', import.meta.url),
  'utf8',
).replaceAll('\r\n', '\n');

const SHAPE_OPTIONS = { includeColumnTypes: false, alterMode: 'existing' } as const;

/** The quoted values of `"<column>" in ('a', 'b')` inside the named CHECK constraint. */
function checkList(constraint: string, column: string): string[] {
  const line = new RegExp(`CONSTRAINT "${constraint}" CHECK \\((.*)\\),?$`, 'm').exec(SQL_TEXT);
  if (!line) throw new Error(`no CHECK ${constraint} in 0560`);
  const list = new RegExp(`"${column}" in \\(([^)]*)\\)`).exec(line[1] ?? '');
  if (!list) throw new Error(`no "${column}" in (...) in ${constraint}`);
  return [...(list[1] ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1] ?? '');
}

describe('0560_payout_batches and src/schema/payout-batches.ts', () => {
  const parsed = parseSql(SQL_TEXT, SHAPE_OPTIONS);

  it('S1 payout_batches matches 0560', () => {
    expect([...parsed.keys()]).toEqual(['payout_batches']);
    expect(getTableConfig(payoutBatches).schema).toBe('app');
    expect(sortedTableShape(drizzleShape(payoutBatches, SHAPE_OPTIONS))).toEqual(
      sortedTableShape(parsed.get('payout_batches') ?? emptyTableShape()),
    );
  });

  it('S3 the status list equals the CHECK list', () => {
    expect(checkList('payout_batches_status_check', 'status')).toEqual([...PAYOUT_BATCH_STATUSES]);
  });

  it('audits payout_batches', () => {
    const attached = [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'\);/g)].map(
      (m) => m[1],
    );
    expect(attached).toEqual(['payout_batches']);
  });
});
