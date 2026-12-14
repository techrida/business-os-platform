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

const SQL_TEXT = readFileSync(
  new URL('../migrations/0585_bank_and_cash.sql', import.meta.url),
  'utf8',
);

type Kind = 'foreignKey' | 'unique' | 'check' | 'index';

interface Shape {
  columns: string[];
  names: Record<Kind, string[]>;
}

const empty = (): Shape => ({
  columns: [],
  names: { foreignKey: [], unique: [], check: [], index: [] },
});

/** `"a", "b"` -> `a,b`. */
const cols = (list: string) => list.replaceAll('"', '').replaceAll(' ', '');
const indexColumns = (list: string) =>
  list
    .split(/,(?![^(]*\))/)
    .map((column) => (column.includes('(') ? '(sql)' : column.replaceAll('"', '').trim()))
    .join(',');

/** One comparable line per constraint: the name, plus its columns (and parent, for a foreign key). */
function sqlEntry(kind: Kind, name: string, definition: string): string {
  if (kind === 'foreignKey') {
    const m = /^FOREIGN KEY \(([^)]*)\) REFERENCES "app"\."(\w+)"\(([^)]*)\)/.exec(definition);
    if (!m) throw new Error(`unparsed foreign key ${name}: ${definition}`);
    return `${name} (${cols(m[1] ?? '')}) -> ${m[2] ?? ''}(${cols(m[3] ?? '')})`;
  }
  if (kind === 'unique') {
    const m = /^UNIQUE\(([^)]*)\)/.exec(definition);
    if (!m) throw new Error(`unparsed unique key ${name}: ${definition}`);
    return `${name} (${cols(m[1] ?? '')})`;
  }
  return name;
}

function kindOf(definition: string): Kind {
  if (definition.startsWith('FOREIGN KEY')) return 'foreignKey';
  if (definition.startsWith('UNIQUE')) return 'unique';
  if (definition.startsWith('CHECK')) return 'check';
  throw new Error(`unknown constraint: ${definition}`);
}

/** Tables, columns and named constraints/indexes, read from the migration text. */
function parseSql(text: string): Map<string, Shape> {
  const tables = new Map<string, Shape>();
  const shapeOf = (table: string) => {
    const shape = tables.get(table) ?? empty();
    tables.set(table, shape);
    return shape;
  };
  for (const block of text.matchAll(/CREATE TABLE "app"\."(\w+)" \(\n([\s\S]*?)\n\);/g)) {
    const shape = shapeOf(block[1] ?? '');
    for (const line of (block[2] ?? '').split('\n')) {
      const constraint = /^\s*CONSTRAINT "(\w+)" (.*)$/.exec(line);
      if (constraint) {
        const kind = kindOf(constraint[2] ?? '');
        shape.names[kind].push(sqlEntry(kind, constraint[1] ?? '', constraint[2] ?? ''));
        continue;
      }
      const column = /^\s*"(\w+)" /.exec(line);
      if (column) shape.columns.push(column[1] ?? '');
    }
  }
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \((.*)\);$/gm,
  )) {
    shapeOf(m[2] ?? '').names.index.push(`${m[1] ?? ''} (${indexColumns(m[3] ?? '')})`);
  }
  return tables;
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((c) => c.name),
    names: {
      foreignKey: config.foreignKeys.map((fk) => {
        const ref = fk.reference();
        const parent = getTableConfig(ref.foreignTable).name;
        const own = ref.columns.map((c) => c.name).join(',');
        const theirs = ref.foreignColumns.map((c) => c.name).join(',');
        return `${fk.getName()} (${own}) -> ${parent}(${theirs})`;
      }),
      unique: config.uniqueConstraints.map(
        (u) => `${u.getName() ?? '(unnamed)'} (${u.columns.map((c) => c.name).join(',')})`,
      ),
      check: config.checks.map((c) => c.name),
      index: config.indexes.map(
        (i) =>
          `${i.config.name ?? '(unnamed)'} (${i.config.columns
            .map((c) => ('name' in c ? c.name : '(sql)'))
            .join(',')})`,
      ),
    },
  };
}

const sorted = (shape: Shape): Shape => ({
  columns: [...shape.columns].sort(),
  names: {
    foreignKey: [...shape.names.foreignKey].sort(),
    unique: [...shape.names.unique].sort(),
    check: [...shape.names.check].sort(),
    index: [...shape.names.index].sort(),
  },
});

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
  const parsed = parseSql(SQL_TEXT);

  it('create the same three tables', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it.each(Object.keys(DRIZZLE))('%s: same columns, constraints and indexes', (name) => {
    const table = DRIZZLE[name];
    if (table === undefined) throw new Error(`no Drizzle table for ${name}`);
    expect(getTableConfig(table).schema).toBe('app');
    const sqlShape = parsed.get(name) ?? empty();
    expect(sorted(drizzleShape(table))).toEqual(sorted(sqlShape));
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
