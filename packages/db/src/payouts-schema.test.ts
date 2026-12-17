// The Drizzle schema of 0525_payouts (src/schema/payouts.ts) must describe the SQL: the same tables and columns,
// the same foreign keys (name, columns, parent table and parent columns), unique keys and indexes (name and columns)
// and checks (name only), and the same allow-lists as the exported catalogues. No database needed: this reads the
// migration file. A copy of payments-schema.test.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/payouts-schema.test.ts
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import {
  PAYOUT_LINE_SOURCE_KINDS,
  PAYOUT_METHODS,
  PAYOUT_PAYEE_KINDS,
  PAYOUT_STATUSES,
  payoutLines,
  payoutProofs,
  payouts,
} from './schema/payouts.js';
import {
  drizzleShape,
  emptyTableShape,
  parseSql,
  sortedTableShape,
} from './testing/schema-shape.js';

const SQL_0525 = readFileSync(
  new URL('../migrations/0525_payouts.sql', import.meta.url),
  'utf8',
).replaceAll('\r\n', '\n');
const SQL_0560 = readFileSync(
  new URL('../migrations/0560_payout_batches.sql', import.meta.url),
  'utf8',
).replaceAll('\r\n', '\n');
const SQL_0586 = readFileSync(
  new URL('../migrations/0586_deposit_and_cash_links.sql', import.meta.url),
  'utf8',
).replaceAll('\r\n', '\n');
const SQL_0605 = readFileSync(
  new URL('../migrations/0605_employee_payouts.sql', import.meta.url),
  'utf8',
).replaceAll('\r\n', '\n');
const SQL_0615 = readFileSync(
  new URL('../migrations/0615_tax_returns.sql', import.meta.url),
  'utf8',
).replaceAll('\r\n', '\n');
const SQL_0660 = readFileSync(
  new URL('../migrations/0660_payslip_payout_links.sql', import.meta.url),
  'utf8',
).replaceAll('\r\n', '\n');
const SQL_TEXT = `${SQL_0525}\n${SQL_0560}\n${SQL_0586}\n${SQL_0605}\n${SQL_0615}\n${SQL_0660}`;
const PAYOUT_ADVANCE_SQL_TEXT = readFileSync(
  new URL('../migrations/0555_payout_advance_lines.sql', import.meta.url),
  'utf8',
).replaceAll('\r\n', '\n');

const DRIZZLE: Record<string, PgTable> = {
  payouts,
  payout_lines: payoutLines,
  payout_proofs: payoutProofs,
};

/** Constraints that live in SQL only: cash account and cheque FKs from 0586. */
const SQL_ONLY: string[] = [
  'payouts_from_cash_account_fk',
  'payouts_cheque_fk',
  'payout_lines_tax_payment_fk',
];

const SHAPE_OPTIONS = { includeColumnTypes: false, sqlOnlyConstraints: SQL_ONLY } as const;

/** The quoted values of `"<column>" in ('a', 'b')` inside the named CHECK constraint. */
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function checkList(constraint: string, column: string, text: string = SQL_TEXT): string[] {
  const line = new RegExp(
    `(?:CONSTRAINT|ADD CONSTRAINT) "${escapeRegExp(constraint)}" CHECK \\((.*)\\)[,;]?$`,
    'm',
  ).exec(text);
  if (!line) throw new Error(`no CHECK ${constraint} in SQL text`);
  const list = new RegExp(`"${escapeRegExp(column)}" in \\(([^)]*)\\)`).exec(line[1] ?? '');
  if (!list) throw new Error(`no "${column}" in (...) in ${constraint}`);
  return [...(list[1] ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1] ?? '');
}

describe('0525_payouts and src/schema/payouts.ts', () => {
  const parsed = parseSql(SQL_TEXT, SHAPE_OPTIONS);

  const same = (name: string) => {
    const table = DRIZZLE[name];
    if (table === undefined) throw new Error(`no Drizzle table for ${name}`);
    expect(getTableConfig(table).schema).toBe('app');
    expect(sortedTableShape(drizzleShape(table, SHAPE_OPTIONS))).toEqual(
      sortedTableShape(parsed.get(name) ?? emptyTableShape()),
    );
  };

  it('creates the same three tables', () => {
    expect(
      [...parseSql(SQL_0525, { includeColumnTypes: false, alterMode: 'existing' }).keys()].sort(),
    ).toEqual(Object.keys(DRIZZLE).sort());
  });

  it('S1 payouts matches 0525, 0560, and the 0586 links', () => {
    same('payouts');
  });

  it('S2 payout_lines matches 0525', () => {
    same('payout_lines');
  });

  it('S3 payout_proofs matches 0525, and the payout kind checks match 0605', () => {
    same('payout_proofs');
    expect(checkList('payouts_status_check', 'status')).toEqual([...PAYOUT_STATUSES]);
    expect(checkList('payouts_method_check', 'method')).toEqual([...PAYOUT_METHODS]);
    expect(checkList('payouts_payee_kind_check', 'payee_kind', SQL_0605)).toEqual([
      'vendor',
      'employee',
    ]);
    expect(checkList('payouts_payee_kind_check', 'payee_kind', SQL_0615)).toEqual([
      ...PAYOUT_PAYEE_KINDS,
    ]);
    expect(checkList('payout_lines_source_kind_check', 'source_kind', SQL_0660)).toEqual([
      ...PAYOUT_LINE_SOURCE_KINDS,
    ]);
    expect(
      checkList('payout_lines_source_kind_check', 'source_kind', PAYOUT_ADVANCE_SQL_TEXT),
    ).toContain('advance');
  });

  it('audits every table it creates', () => {
    const attached = [...SQL_0525.matchAll(/SELECT audit\.attach\('app\.(\w+)'\);/g)].map(
      (m) => m[1],
    );
    expect(attached.sort()).toEqual(Object.keys(DRIZZLE).sort());
  });
});
