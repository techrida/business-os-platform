// The Drizzle schema of 0019_open_items, with the posting_events changes of 0350_posting_contract, 0530_tax_code_example_flags, and 0565_vendor_credit_note_open_items (src/schema/ledger.ts),
// must describe the SQL: the same tables and columns,
// the same foreign keys (name, columns, parent table and parent columns), unique keys and indexes (name and columns)
// and checks (name only), the same view columns, and the same allow-lists as the exported catalogues that
// LedgerService types its writes with. No database needed: this reads the migration file.
// Run with: pnpm --filter @bos/db exec vitest run src/ledger-schema.test.ts
import { readFileSync } from 'node:fs';

import { getTableConfig, getViewConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import * as api from './index.js';
import {
  OPEN_ITEM_SOURCE_TYPES,
  POSTING_EVENTS,
  RECEIVABLE_SOURCE_TYPES,
  WITHHOLDING_APPLIES_TO,
  openItemAllocations,
  openItemBalances,
  openItems,
  postingEvents,
  withholdingCodes,
} from './schema/ledger.js';
import {
  drizzleShape,
  emptyTableShape,
  parseSql,
  sortedTableShape,
} from './testing/schema-shape.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0019_open_items.sql', import.meta.url),
  'utf8',
);
const POSTING_CONTRACT_SQL = readFileSync(
  new URL('../migrations/0350_posting_contract.sql', import.meta.url),
  'utf8',
);
const TAX_CODE_FLAGS_SQL = readFileSync(
  new URL('../migrations/0530_tax_code_example_flags.sql', import.meta.url),
  'utf8',
);
const CREDIT_NOTE_ITEMS_SQL = readFileSync(
  new URL('../migrations/0565_vendor_credit_note_open_items.sql', import.meta.url),
  'utf8',
);
const OPENING_SOURCE_TYPES_SQL = readFileSync(
  new URL('../migrations/0641_open_item_opening_source_types.sql', import.meta.url),
  'utf8',
);

/** Constraints that live in SQL only (Drizzle 0.45 cannot express EXCLUDE). */
const SQL_ONLY = ['withholding_codes_no_overlap'];

const SHAPE_OPTIONS = {
  includeColumnTypes: false,
  alterMode: 'existing',
  sqlOnlyConstraints: SQL_ONLY,
} as const;

const DRIZZLE: Record<string, PgTable> = {
  withholding_codes: withholdingCodes,
  open_items: openItems,
  open_item_allocations: openItemAllocations,
  posting_events: postingEvents,
};

const APPEND_ONLY = ['open_items', 'open_item_allocations', 'posting_events'];

/** The quoted values of `"<column>" in ('a', 'b')` inside the named CHECK constraint. */
function checkList(constraint: string, column: string, text = SQL_TEXT): string[] {
  const escapedConstraint = constraint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedColumn = column.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const line = new RegExp(
    `(?:ADD )?CONSTRAINT "${escapedConstraint}" CHECK \\((.*)\\)[,;]?$`,
    'm',
  ).exec(text);
  if (!line) throw new Error(`no CHECK ${constraint} in the migration`);
  const list = new RegExp(`"${escapedColumn}" in \\(([^)]*)\\)`).exec(line[1] ?? '');
  if (!list) throw new Error(`no "${column}" in (...) in ${constraint}`);
  return [...(list[1] ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1] ?? '');
}

/** The output column names of CREATE VIEW open_item_balances: the alias, or the column itself. */
function viewColumns(): string[] {
  const view = /CREATE VIEW "app"\."open_item_balances"[^\n]*\nSELECT\n([\s\S]*?)\nFROM /;
  const m = view.exec(SQL_TEXT);
  if (!m) throw new Error('no open_item_balances view in 0019');
  return (m[1] ?? '').split('\n').map((line) => {
    const names = [...line.matchAll(/"(\w+)"/g)].map((n) => n[1] ?? '');
    return names.at(-1) ?? '';
  });
}

describe('0019_open_items and src/schema/ledger.ts', () => {
  const stripCreateTables = (text: string) =>
    text.replace(/CREATE TABLE "app"\."\w+" \(\n[\s\S]*?\n\);/g, '');
  const parsed = parseSql(
    [
      SQL_TEXT,
      stripCreateTables(POSTING_CONTRACT_SQL),
      stripCreateTables(TAX_CODE_FLAGS_SQL),
      stripCreateTables(CREDIT_NOTE_ITEMS_SQL),
    ].join('\n'),
    SHAPE_OPTIONS,
  );

  it('create the same four tables', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it.each(Object.keys(DRIZZLE))('%s: same columns, keys, checks and indexes', (name) => {
    const table = DRIZZLE[name];
    if (table === undefined) throw new Error(`no Drizzle table for ${name}`);
    expect(getTableConfig(table).schema).toBe('app');
    expect(sortedTableShape(drizzleShape(table, SHAPE_OPTIONS))).toEqual(
      sortedTableShape(parsed.get(name) ?? emptyTableShape()),
    );
  });

  it('declares the view open_item_balances with the columns the SQL selects', () => {
    const config = getViewConfig(openItemBalances);
    expect(config.schema).toBe('app');
    expect(config.name).toBe('open_item_balances');
    const drizzleColumns = Object.values(config.selectedFields).map(
      (c) => (c as { name: string }).name,
    );
    expect(drizzleColumns.sort()).toEqual(viewColumns().sort());
  });

  it('keeps the SQL allow-lists equal to the exported catalogues', () => {
    expect(
      checkList('open_items_source_type_check', 'source_type', OPENING_SOURCE_TYPES_SQL).sort(),
    ).toEqual([...OPEN_ITEM_SOURCE_TYPES].sort());
    expect(
      checkList('open_items_source_side_check', 'source_type', OPENING_SOURCE_TYPES_SQL).sort(),
    ).toEqual([...RECEIVABLE_SOURCE_TYPES].sort());
    // 0350 dropped this check; it documents only the seven 0019 open-item sources plus allocation.
    expect(checkList('posting_events_source_type_check', 'source_type')).toEqual([
      'tax_invoice',
      'debit_note',
      'credit_note',
      'payment',
      'vendor_bill',
      'vendor_payment',
      'vendor_debit_note',
      'allocation',
    ]);
    expect(checkList('posting_events_event_check', 'event')).toEqual([...POSTING_EVENTS]);
    expect(checkList('withholding_codes_applies_to_check', 'applies_to')).toEqual([
      ...WITHHOLDING_APPLIES_TO,
    ]);
  });

  it('already allows the three P4 payable sources and events', () => {
    expect(OPEN_ITEM_SOURCE_TYPES).toEqual(
      expect.arrayContaining(['vendor_bill', 'vendor_payment', 'vendor_debit_note']),
    );
    expect(POSTING_EVENTS).toEqual(
      expect.arrayContaining([
        'vendor_bill_posted',
        'vendor_payment_made',
        'vendor_debit_note_issued',
      ]),
    );
  });

  it('forbids overlapping withholding-code periods per (tenant_id, code) with an EXCLUDE constraint', () => {
    expect(SQL_TEXT).toContain(
      `ALTER TABLE "app"."withholding_codes" ADD CONSTRAINT "withholding_codes_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "code" WITH =, daterange("effective_from", "effective_to", '[)') WITH &&);`,
    );
  });

  it.each(APPEND_ONLY)(
    '%s: append-only (raise trigger, no UPDATE or DELETE for bos_app)',
    (name) => {
      expect(SQL_TEXT).toContain(
        `CREATE TRIGGER "${name}_append_only" BEFORE UPDATE OR DELETE ON "app"."${name}"`,
      );
      expect(SQL_TEXT).toContain(`REVOKE UPDATE, DELETE ON "app"."${name}" FROM "bos_app";`);
      const columns = getTableConfig(DRIZZLE[name] as PgTable).columns.map((c) => c.name);
      expect(columns.filter((c) => c === 'updated_at' || c === 'version')).toEqual([]);
    },
  );

  it('checks the allocation cap at commit, not per statement', () => {
    expect(SQL_TEXT).toMatch(
      /CREATE CONSTRAINT TRIGGER "open_item_allocations_cap" AFTER INSERT ON "app"\."open_item_allocations"\nDEFERRABLE INITIALLY DEFERRED\n/,
    );
  });

  it('audits every table it creates', () => {
    const attached = [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'\);/g)].map(
      (m) => m[1],
    );
    expect(attached.sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it('exports the ledger tables from the package', () => {
    expect(api.openItems).toBe(openItems);
    expect(api.openItemAllocations).toBe(openItemAllocations);
    expect(api.postingEvents).toBe(postingEvents);
    expect(api.openItemBalances).toBe(openItemBalances);
    expect(api.withholdingCodes).toBe(withholdingCodes);
  });
  it('drops the two posting_events lists in 0350 and adds the contract columns', () => {
    expect(POSTING_CONTRACT_SQL).toContain(
      'ALTER TABLE "app"."posting_events" DROP CONSTRAINT "posting_events_event_check";',
    );
    expect(POSTING_CONTRACT_SQL).toContain(
      'ALTER TABLE "app"."posting_events" DROP CONSTRAINT "posting_events_source_type_check";',
    );
    const config = getTableConfig(postingEvents);
    const checks = config.checks.map((c) => c.name);
    expect(checks).not.toContain('posting_events_event_check');
    expect(checks).not.toContain('posting_events_source_type_check');
    expect(checks).toContain('posting_events_schema_version_check');
    expect(checks).toContain('posting_events_accounting_date_check');
    expect(config.columns.map((c) => c.name)).toEqual(
      expect.arrayContaining(['schema_version', 'accounting_date', 'reverses_event_id']),
    );
  });

  it('adds is_example and signoff_id to withholding_codes in 0530', () => {
    expect(TAX_CODE_FLAGS_SQL).toContain(
      'ALTER TABLE "app"."withholding_codes" ADD CONSTRAINT "withholding_codes_signoff_fk"',
    );
    const config = getTableConfig(withholdingCodes);
    expect(config.foreignKeys.map((fk) => fk.getName())).toContain('withholding_codes_signoff_fk');
    expect(config.columns.map((c) => c.name)).toEqual(
      expect.arrayContaining(['is_example', 'signoff_id']),
    );
  });

  it('0565 adds vendor_credit_note before F33 widens the list', () => {
    expect(checkList('open_items_source_type_check', 'source_type', CREDIT_NOTE_ITEMS_SQL)).toEqual(
      [
        'tax_invoice',
        'debit_note',
        'credit_note',
        'payment',
        'vendor_bill',
        'vendor_payment',
        'vendor_debit_note',
        'vendor_credit_note',
      ],
    );
    expect(OPEN_ITEM_SOURCE_TYPES).toContain('vendor_credit_note');
    expect(checkList('open_items_source_side_check', 'source_type', CREDIT_NOTE_ITEMS_SQL)).toEqual(
      ['tax_invoice', 'debit_note', 'credit_note', 'payment'],
    );
    expect(RECEIVABLE_SOURCE_TYPES).not.toContain('vendor_credit_note');
  });
});
