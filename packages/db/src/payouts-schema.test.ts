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

type Kind = 'foreignKey' | 'unique' | 'check' | 'index';

interface Shape {
  columns: string[];
  names: Record<Kind, string[]>;
}

const empty = (): Shape => ({
  columns: [],
  names: { foreignKey: [], unique: [], check: [], index: [] },
});

/** Constraints that live in SQL only: cash account and cheque FKs from 0586. */
const SQL_ONLY: string[] = [
  'payouts_from_cash_account_fk',
  'payouts_cheque_fk',
  'payout_lines_tax_payment_fk',
];

/** `"a", "b"` -> `a,b`. */
const cols = (list: string) => list.replaceAll('"', '').replaceAll(' ', '');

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
    if (!((block[1] ?? '') in DRIZZLE)) continue;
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
  // Add columns, constraints and drops in the order the migrations write them, so a drop then add of one
  // constraint name leaves one entry.
  const alter =
    /ALTER TABLE "app"\."(\w+)" (?:ADD COLUMN "(\w+)" [^;]+|DROP CONSTRAINT "(\w+)";|ADD CONSTRAINT "(\w+)" (.*);)/g;
  for (const m of text.matchAll(alter)) {
    const table = m[1] ?? '';
    if (!(table in DRIZZLE)) continue;
    if (m[2] !== undefined) {
      shapeOf(table).columns.push(m[2]);
    } else if (m[3] !== undefined) {
      for (const names of Object.values(shapeOf(table).names)) {
        const index = names.findIndex((entry) => entry.startsWith(`${m[3]} `) || entry === m[3]);
        if (index >= 0) names.splice(index, 1);
      }
    } else if (m[4] !== undefined && !SQL_ONLY.includes(m[4])) {
      // 0525 also adds a unique key to payment_request_lines; payables-schema.test.ts compares that table.
      const kind = kindOf(m[5] ?? '');
      shapeOf(table).names[kind].push(sqlEntry(kind, m[4], m[5] ?? ''));
    }
  }
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \(([^)]*)\)/g,
  )) {
    if (!((m[2] ?? '') in DRIZZLE)) continue;
    shapeOf(m[2] ?? '').names.index.push(`${m[1] ?? ''} (${cols(m[3] ?? '')})`);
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
  const parsed = parseSql(SQL_TEXT);

  const same = (name: string) => {
    const table = DRIZZLE[name];
    if (table === undefined) throw new Error(`no Drizzle table for ${name}`);
    expect(getTableConfig(table).schema).toBe('app');
    expect(sorted(drizzleShape(table))).toEqual(sorted(parsed.get(name) ?? empty()));
  };

  it('creates the same three tables', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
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
