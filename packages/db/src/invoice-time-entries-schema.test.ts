// The Drizzle schema of 0935_invoice_time_entries (src/schema/invoice-time-entries.ts) must describe the SQL: the same
// columns, foreign keys (name, columns, parent table and parent columns), unique keys and indexes (name and columns)
// and checks (name only), and the status allow-list must equal the exported catalogue. No database needed.
// Run with: pnpm --filter @bos/db exec vitest run src/invoice-time-entries-schema.test.ts
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import {
  INVOICE_TIME_RATE_SOURCES,
  INVOICE_TIME_RELEASE_REASONS,
  invoiceTimeEntries,
} from './schema/invoice-time-entries.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0935_invoice_time_entries.sql', import.meta.url),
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

/** Constraints that live in SQL only: none in 0935. */
const SQL_ONLY: string[] = [];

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
  for (const m of text.matchAll(/ALTER TABLE "app"\."(\w+)" ADD CONSTRAINT "(\w+)" (.*);/g)) {
    if (SQL_ONLY.includes(m[2] ?? '')) continue;
    const kind = kindOf(m[3] ?? '');
    shapeOf(m[1] ?? '').names[kind].push(sqlEntry(kind, m[2] ?? '', m[3] ?? ''));
  }
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \(([^)]*)\)/g,
  )) {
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

const DRIZZLE: Record<string, PgTable> = { invoice_time_entries: invoiceTimeEntries };

/** The quoted values of the `"column" in ('a', 'b')` check, read from the SQL text. */
function allowList(column: string): string[] {
  const line = SQL_TEXT.split('\n').find((l) => l.includes(`CHECK ("${column}" in (`)) ?? '';
  return [...line.matchAll(/'([a-z_]+)'/g)].map((x) => x[1] ?? '');
}

describe('0935_invoice_time_entries and src/schema/invoice-time-entries.ts', () => {
  const parsed = parseSql(SQL_TEXT);

  it('creates one table', () => {
    expect([...parsed.keys()]).toEqual(['invoice_time_entries']);
  });

  it('describes the same columns, keys, checks and indexes', () => {
    expect(getTableConfig(invoiceTimeEntries).schema).toBe('app');
    expect(sorted(drizzleShape(invoiceTimeEntries))).toEqual(
      sorted(parsed.get('invoice_time_entries') ?? empty()),
    );
  });

  it('requires the display name snapshot for historical annexes', () => {
    expect(SQL_TEXT).toContain('\"person_name\" text NOT NULL');
    expect(invoiceTimeEntries.personName.notNull).toBe(true);
  });

  it('keeps the allow-lists equal to the exported catalogues', () => {
    expect(allowList('rate_source')).toEqual([...INVOICE_TIME_RATE_SOURCES]);
    expect(allowList('release_reason')).toEqual([...INVOICE_TIME_RELEASE_REASONS]);
  });

  it('lets an entry sit on one live invoice only', () => {
    expect(SQL_TEXT).toContain(
      'CREATE UNIQUE INDEX "invoice_time_entries_one_live_idx" ON "app"."invoice_time_entries" USING btree ("tenant_id", "organization_id", "timesheet_entry_id") WHERE "released_at" IS NULL;',
    );
  });

  it('is audited and under the tenant rule', () => {
    const attached = [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'\);/g)].map(
      (m) => m[1],
    );
    expect(attached).toEqual(Object.keys(DRIZZLE));
    expect(SQL_TEXT).toContain("SELECT app.enable_tenant_rls('app.invoice_time_entries');");
  });
});
