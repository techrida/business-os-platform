// The Drizzle schema of 0870_payment_intended_invoices (src/schema/payment-intended-invoices.ts) must describe the
// SQL: the same columns, foreign keys (name, columns, parent table and parent columns), unique keys and indexes (name
// and columns). The table is audited and carries the tenant row rule. No database needed.
// Run with: pnpm --filter @bos/db exec vitest run src/payment-intended-invoices-schema.test.ts
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { paymentIntendedInvoices } from './schema/payment-intended-invoices.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0870_payment_intended_invoices.sql', import.meta.url),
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

/** Constraints that live in SQL only: none in 0870. */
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

describe('0870_payment_intended_invoices and src/schema/payment-intended-invoices.ts', () => {
  const parsed = parseSql(SQL_TEXT);

  it('matches 0870: columns, keys, foreign keys, index, audit and RLS', () => {
    expect([...parsed.keys()]).toEqual(['payment_intended_invoices']);
    expect(getTableConfig(paymentIntendedInvoices).schema).toBe('app');
    const shape = sorted(drizzleShape(paymentIntendedInvoices));
    expect(shape).toEqual(sorted(parsed.get('payment_intended_invoices') ?? empty()));
    expect(shape.columns).toEqual([
      'created_at',
      'id',
      'invoice_id',
      'organization_id',
      'payment_id',
      'tenant_id',
    ]);
    expect(shape.names.unique).toEqual([
      'payment_intended_invoices_tenant_id_unique (tenant_id,id)',
      'payment_intended_invoices_tenant_org_id_unique (tenant_id,organization_id,id)',
      'payment_intended_invoices_tenant_org_payment_invoice_unique (tenant_id,organization_id,payment_id,invoice_id)',
    ]);
    expect(shape.names.foreignKey).toEqual([
      'payment_intended_invoices_invoice_fk (tenant_id,organization_id,invoice_id) -> invoices(tenant_id,organization_id,id)',
      'payment_intended_invoices_payment_fk (tenant_id,organization_id,payment_id) -> payments(tenant_id,organization_id,id)',
      'payment_intended_invoices_tenant_id_tenants_id_fk (tenant_id) -> tenants(id)',
      'payment_intended_invoices_tenant_org_fk (tenant_id,organization_id) -> organizations(tenant_id,id)',
    ]);
    expect(shape.names.index).toEqual([
      'payment_intended_invoices_tenant_org_invoice_idx (tenant_id,organization_id,invoice_id)',
    ]);
    expect(SQL_TEXT).toContain("SELECT audit.attach('app.payment_intended_invoices');");
    expect(
      SQL_TEXT.trimEnd().endsWith("SELECT app.enable_tenant_rls('app.payment_intended_invoices');"),
    ).toBe(true);
  });
});
