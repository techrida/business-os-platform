// The Drizzle schema of 0520_gl_core (src/schema/gl.ts) must describe the SQL: the same tables and columns, the same
// foreign keys (name, columns, parent table and parent columns), unique keys and indexes (name and columns) and
// checks (name only), and the same allow-lists as the exported value lists. The rules of 0521_gl_core_rules are
// checked by their declarations here and by behaviour in gl.test.ts. No database needed: this reads the migrations.
// Run with: pnpm --filter @bos/db exec vitest run src/gl-schema.test.ts
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import * as api from './index.js';
import {
  CASH_FLOW_TAGS,
  GL_ACCOUNT_STATUSES,
  GL_ACCOUNT_TYPES,
  GL_SIDES,
  JOURNAL_TYPES,
  glAccountLinks,
  glAccountRoles,
  glAccounts,
  journalLines,
  journals,
} from './schema/gl.js';

const SQL_TEXT = ['0520_gl_core', '0521_gl_core_rules', '0580_journal_read_indexes']
  .map((name) => readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'))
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

/** Constraints that live in SQL only. */
const SQL_ONLY: string[] = [];

/** `"a", "b"` -> `a,b`. */
const cols = (list: string) => list.replaceAll('"', '').replaceAll(' ', '');

/** An index column list as one comparable string; an expression such as lower("code") becomes (sql). */
const indexColumns = (list: string[]) =>
  list.map((c) => (c.includes('(') ? '(sql)' : c.replaceAll('"', '').trim())).join(',');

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
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \((.*)\);$/gm,
  )) {
    // Split on top-level commas only, so lower("code") stays one column.
    const parts = (m[3] ?? '').split(/,(?![^(]*\))/);
    shapeOf(m[2] ?? '').names.index.push(`${m[1] ?? ''} (${indexColumns(parts)})`);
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
  gl_accounts: glAccounts,
  gl_account_roles: glAccountRoles,
  gl_account_links: glAccountLinks,
  journals,
  journal_lines: journalLines,
};

/** The quoted values of `"<column>" in ('a', 'b')` inside the named CHECK constraint. */
function checkList(constraint: string, column: string): string[] {
  const line = new RegExp(`CONSTRAINT "${constraint}" CHECK \\((.*)\\),?$`, 'm').exec(SQL_TEXT);
  if (!line) throw new Error(`no CHECK ${constraint} in 0520`);
  const list = new RegExp(`"${column}" in \\(([^)]*)\\)`).exec(line[1] ?? '');
  if (!list) throw new Error(`no "${column}" in (...) in ${constraint}`);
  return [...(list[1] ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1] ?? '');
}

describe('0520_gl_core, 0521_gl_core_rules and src/schema/gl.ts', () => {
  const parsed = parseSql(SQL_TEXT);

  it('create the same five tables', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it.each(Object.keys(DRIZZLE))('%s: same columns, keys, checks and indexes', (name) => {
    const table = DRIZZLE[name];
    if (table === undefined) throw new Error(`no Drizzle table for ${name}`);
    expect(getTableConfig(table).schema).toBe('app');
    expect(sorted(drizzleShape(table))).toEqual(sorted(parsed.get(name) ?? empty()));
  });

  it('audits every table it creates', () => {
    const attached = [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'\);/g)].map(
      (m) => m[1],
    );
    expect(attached.sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it('gives every table the tenant rule in its creating migration', () => {
    const ruled = [...SQL_TEXT.matchAll(/SELECT app\.enable_tenant_rls\('app\.(\w+)'\);/g)].map(
      (m) => m[1],
    );
    expect(ruled.sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it('keeps the SQL allow-lists equal to the exported lists', () => {
    expect(checkList('gl_accounts_type_check', 'type')).toEqual([...GL_ACCOUNT_TYPES]);
    expect(checkList('gl_accounts_normal_side_check', 'normal_side')).toEqual([...GL_SIDES]);
    expect(checkList('gl_accounts_cash_flow_tag_check', 'cash_flow_tag')).toEqual([
      ...CASH_FLOW_TAGS,
    ]);
    expect(checkList('gl_accounts_status_check', 'status')).toEqual([...GL_ACCOUNT_STATUSES]);
    expect(checkList('journals_journal_type_check', 'journal_type')).toEqual([...JOURNAL_TYPES]);
  });

  it('ties a line to its header date and generation', () => {
    expect(SQL_TEXT).toContain(
      '\tCONSTRAINT "journal_lines_journal_fk" FOREIGN KEY ("tenant_id", "organization_id", "journal_id", "accounting_date", "generation") REFERENCES "app"."journals"("tenant_id", "organization_id", "id", "accounting_date", "generation"),\n',
    );
    expect(SQL_TEXT).toContain(
      '\tCONSTRAINT "journal_lines_amounts_check" CHECK (("debit_npr" > 0 AND "credit_npr" = 0) OR ("credit_npr" > 0 AND "debit_npr" = 0)),\n',
    );
  });

  it('exports the ledger core tables from the package and leaves later foreign keys out', () => {
    expect(api.glAccounts).toBe(glAccounts);
    expect(api.glAccountRoles).toBe(glAccountRoles);
    expect(api.glAccountLinks).toBe(glAccountLinks);
    expect(api.journals).toBe(journals);
    expect(api.journalLines).toBe(journalLines);
    for (const name of [
      'journals_rule_set_fk',
      'journal_lines_employee_fk',
      'journal_lines_cash_account_fk',
      'journal_lines_asset_fk',
    ]) {
      expect(SQL_TEXT).not.toContain(name);
    }
  });

  it('0580 and gl.ts declare the same journal indexes', () => {
    const indexes = getTableConfig(journals).indexes.map(
      (index) =>
        `${index.config.name ?? ''} (${index.config.columns.map((column) => ('name' in column ? column.name : '')).join(',')})`,
    );
    expect(indexes).toContain(
      'journals_tenant_org_generation_type_idx (tenant_id,organization_id,generation,journal_type)',
    );
    expect(indexes).toContain(
      'journals_tenant_org_source_idx (tenant_id,organization_id,source_type,source_id)',
    );
    expect(parsed.get('journals')?.names.index).toEqual(expect.arrayContaining(indexes));
  });

  it.each(['gl_account_roles', 'journals', 'journal_lines'])(
    '%s: append-only (raise trigger, no UPDATE or DELETE for bos_app)',
    (name) => {
      expect(SQL_TEXT).toContain(
        `CREATE TRIGGER "${name}_append_only" BEFORE UPDATE OR DELETE ON "app"."${name}"\nFOR EACH ROW EXECUTE FUNCTION "app"."ledger_append_only"();`,
      );
      expect(SQL_TEXT).toContain(`REVOKE UPDATE, DELETE ON "app"."${name}" FROM "bos_app";`);
      const columns = getTableConfig(DRIZZLE[name] as PgTable).columns.map((c) => c.name);
      expect(columns.filter((c) => c === 'updated_at' || c === 'version')).toEqual([]);
    },
  );

  it('checks the journal balance and the line count at commit, not per statement', () => {
    expect(SQL_TEXT).toMatch(
      /CREATE CONSTRAINT TRIGGER "journal_lines_balanced" AFTER INSERT ON "app"\."journal_lines"\nDEFERRABLE INITIALLY DEFERRED\n/,
    );
    expect(SQL_TEXT).toMatch(
      /CREATE CONSTRAINT TRIGGER "journals_has_lines" AFTER INSERT ON "app"\."journals"\nDEFERRABLE INITIALLY DEFERRED\n/,
    );
  });

  it('declares each rule trigger of 0521 and no SECURITY DEFINER', () => {
    for (const name of [
      'gl_accounts_guard',
      'journals_period_guard',
      'journals_source_match',
      'journal_lines_same_transaction',
      'journal_lines_account_match',
    ]) {
      expect(SQL_TEXT).toContain(`CREATE TRIGGER "${name}"`);
    }
    expect(SQL_TEXT).not.toContain('SECURITY DEFINER');
  });
});
