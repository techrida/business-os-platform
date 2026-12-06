// The Drizzle schema of 0865_document_templates (src/schema/document-templates.ts) must describe the SQL: the same
// columns, foreign keys (name, columns, parent table and parent columns), unique keys and indexes (name and columns)
// and checks (name only); the status allow-list must equal the exported catalogue; the guard, audit and RLS lines
// must be there. No database needed.
// Run with: pnpm --filter @bos/db exec vitest run src/document-templates-schema.test.ts
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { DOCUMENT_TEMPLATE_STATUSES, documentTemplates } from './schema/document-templates.js';

/** Only the document_templates part of 0865: its quotation_versions statements are checked in quotations-schema.test.ts. */
const SQL_TEXT = readFileSync(
  new URL('../migrations/0865_document_templates.sql', import.meta.url),
  'utf8',
)
  .split('\n')
  .filter((line) => !line.startsWith('ALTER TABLE "app"."quotation_versions"'))
  .join('\n');

type Kind = 'foreignKey' | 'unique' | 'check' | 'index';

interface Shape {
  columns: string[];
  names: Record<Kind, string[]>;
}

const empty = (): Shape => ({
  columns: [],
  names: { foreignKey: [], unique: [], check: [], index: [] },
});

/** Constraints that live in SQL only: none in 0865. */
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

describe('0865_document_templates and src/schema/document-templates.ts', () => {
  const parsed = parseSql(SQL_TEXT);

  it('matches 0865: columns, keys, checks, indexes, guard, audit and RLS', () => {
    expect([...parsed.keys()]).toEqual(['document_templates']);
    expect(getTableConfig(documentTemplates).schema).toBe('app');
    const shape = parsed.get('document_templates') ?? empty();
    expect(sorted(drizzleShape(documentTemplates))).toEqual(sorted(shape));
    expect(shape.names.unique).toHaveLength(2);
    expect(shape.names.foreignKey).toHaveLength(6);
    expect(shape.names.check).toHaveLength(11);
    expect(shape.names.index.map((i) => i.split(' ')[0])).toEqual([
      'document_templates_one_default_quotation_idx',
      'document_templates_one_default_contract_idx',
      'document_templates_tenant_org_type_status_idx',
    ]);
    expect(SQL_TEXT).toContain(
      'CREATE TRIGGER "document_templates_guard" BEFORE UPDATE OR DELETE ON "app"."document_templates"',
    );
    expect(SQL_TEXT).toContain("SELECT audit.attach('app.document_templates');");
    expect(SQL_TEXT).toContain("SELECT app.enable_tenant_rls('app.document_templates');");
    const statuses =
      /CONSTRAINT "document_templates_status_check" CHECK \("status" IN \(([^)]*)\)\)/.exec(
        SQL_TEXT,
      );
    expect([...(statuses?.[1] ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1])).toEqual([
      ...DOCUMENT_TEMPLATE_STATUSES,
    ]);
  });
});
