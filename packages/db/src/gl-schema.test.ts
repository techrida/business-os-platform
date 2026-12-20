// The Drizzle schema of 0520_gl_core (src/schema/gl.ts) must describe the SQL: the same tables and columns, the same
// foreign keys (name, columns, parent table and parent columns), unique keys and indexes (name and columns) and
// checks (name only), and the same allow-lists as the exported value lists. The rules of 0521_gl_core_rules are
// checked by their declarations here and by behaviour in gl.test.ts. No database needed: this reads the migrations.
// Run with: pnpm --filter @bos/db exec vitest run src/gl-schema.test.ts
import { existsSync, readFileSync } from 'node:fs';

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
import {
  drizzleShape,
  emptyTableShape,
  parseSql,
  sortedTableShape,
} from './testing/schema-shape.js';

const SQL_TEXT = ['0520_gl_core', '0521_gl_core_rules', '0580_journal_read_indexes']
  .map((name) => readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'))
  .join('\n');

/** 0981/0982 unify the party tables. They land with W1-DB-MIGRATION; apply them when present. */
const readWhenPresent = (file: string): string => {
  const url = new URL(`../migrations/${file}`, import.meta.url);
  return existsSync(url) ? readFileSync(url, 'utf8') : '';
};
const UNIFY_SQL = readWhenPresent('0981_party_unified_schema.sql');
const CLEANUP_SQL = readWhenPresent('0982_party_unified_cleanup.sql');
const HAS_UNIFY = UNIFY_SQL !== '' && CLEANUP_SQL !== '';
/** Drops the tables 0981/0982 create so only their ALTER lines reach the parser. */
const stripCreateTables = (text: string) =>
  text.replace(/CREATE TABLE "app"\."\w+" \(\n[\s\S]*?\n\);/g, '');

// alterMode 'existing': 0981/0982 also touch tables this group does not model (parties, customers, vendors).
const SHAPE_OPTIONS = { includeColumnTypes: false, alterMode: 'existing' } as const;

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
  const parsed = parseSql(
    HAS_UNIFY
      ? `${SQL_TEXT}\n${stripCreateTables(UNIFY_SQL)}\n${stripCreateTables(CLEANUP_SQL)}`
      : SQL_TEXT,
    SHAPE_OPTIONS,
  );

  it('create the same five tables', () => {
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
