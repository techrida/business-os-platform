// The Drizzle schema of 0585_bank_and_cash (src/schema/bank.ts) must describe the SQL: the same tables and columns,
// the same foreign keys (name, columns, parent table and parent columns), unique keys and indexes (name and columns)
// and checks (name only). No database needed: this reads the migration file.
// Run with: pnpm --filter @bos/db exec vitest run src/bank-schema.test.ts
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import {
  BANK_ENTRY_KINDS,
  BANK_ENTRY_STATUSES,
  bankEntries,
  cashAccounts,
  CHEQUE_DIRECTIONS,
  CHEQUE_STATUSES,
  cheques,
} from './schema/bank.js';
import { COMPANY_ACCOUNT_STATUSES } from './schema/company-accounts.js';

import {
  drizzleShape,
  emptyTableShape,
  parseSql,
  sortedTableShape,
} from './testing/schema-shape.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0585_bank_and_cash.sql', import.meta.url),
  'utf8',
);

const SHAPE_OPTIONS = { includeColumnTypes: false } as const;

const DRIZZLE: Record<string, PgTable> = {
  cash_accounts: cashAccounts,
  bank_entries: bankEntries,
  cheques,
};

/** The quoted values of `"<column>" in ('a', 'b')` inside the named CHECK constraint. */
function checkList(constraint: string, column: string): string[] {
  const escapedConstraint = constraint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedColumn = column.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const line = new RegExp(`CONSTRAINT "${escapedConstraint}" CHECK \\((.*)\\),?$`, 'm').exec(
    SQL_TEXT,
  );
  if (!line) throw new Error(`no CHECK ${constraint} in 0585_bank_and_cash`);
  const list = new RegExp(`"${escapedColumn}" in \\(([^)]*)\\)`).exec(line[1] ?? '');
  if (!list) throw new Error(`no "${column}" in (...) in ${constraint}`);
  return [...(list[1] ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1] ?? '');
}

describe('0585_bank_and_cash and src/schema/bank.ts', () => {
  const parsed = parseSql(SQL_TEXT, SHAPE_OPTIONS);

  it('create the same three tables', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it.each(Object.keys(DRIZZLE))('%s: same columns, constraints and indexes', (name) => {
    const table = DRIZZLE[name];
    if (table === undefined) throw new Error(`no Drizzle table for ${name}`);
    expect(getTableConfig(table).schema).toBe('app');
    const sqlShape = parsed.get(name) ?? emptyTableShape();
    expect(sortedTableShape(drizzleShape(table, SHAPE_OPTIONS))).toEqual(
      sortedTableShape(sqlShape),
    );
  });

  it('audits every table and gives it the tenant rule', () => {
    const audited = [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'\)/g)].map(
      (m) => m[1],
    );
    const tenantScoped = [
      ...SQL_TEXT.matchAll(/SELECT app\.enable_tenant_rls\('app\.(\w+)'\)/g),
    ].map((m) => m[1]);
    expect(audited.sort()).toEqual(Object.keys(DRIZZLE).sort());
    expect(tenantScoped.sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it('keeps the allow-lists equal to the exported lists', () => {
    expect(checkList('bank_entries_kind_check', 'kind')).toEqual([...BANK_ENTRY_KINDS]);
    expect(checkList('bank_entries_status_check', 'status')).toEqual([...BANK_ENTRY_STATUSES]);
    expect(checkList('cheques_direction_check', 'direction')).toEqual([...CHEQUE_DIRECTIONS]);
    expect(checkList('cheques_status_check', 'status')).toEqual([...CHEQUE_STATUSES]);
    expect(checkList('cash_accounts_status_check', 'status')).toEqual([
      ...COMPANY_ACCOUNT_STATUSES,
    ]);
  });

  it('declares the three guards and no SECURITY DEFINER', () => {
    expect(SQL_TEXT).toContain('CREATE TRIGGER "cash_accounts_guard"');
    expect(SQL_TEXT).toContain('CREATE TRIGGER "bank_entries_guard"');
    expect(SQL_TEXT).toContain('CREATE TRIGGER "cheques_guard"');
    expect(SQL_TEXT).not.toContain('SECURITY DEFINER');
  });
});
