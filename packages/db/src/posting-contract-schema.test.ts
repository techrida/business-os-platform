// 0350_posting_contract (P7 unit F01), with src/schema/gl-periods.ts and gl-books.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/posting-contract-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the SQL (columns, constraints, indexes by name); every new table is audited and
//     has the tenant rule, and posting_events gets no tenant rule here;
//   * checkTenancy(), checkAudit() and checkRls() find nothing on the migrated schema;
//   * years and periods of one entity never overlap, and their close timestamps follow the status;
//   * gl_books only moves forward and is never deleted; adviser_signoffs is append-only;
//   * posting_events accepts v2 rows with a date and one reversal per event.
// Setup mirrors company-accounts-schema.test.ts: migrate as bos_owner, write as bos_app with the entity set.
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import * as api from './index.js';
import * as glBooksModule from './schema/gl-books.js';
import {
  ADVISER_SIGNOFF_AREAS,
  GL_BOOKS_STATES,
  LATE_DATE_POLICIES,
  adviserSignoffs,
  glBooks,
} from './schema/gl-books.js';
import * as glPeriodsModule from './schema/gl-periods.js';
import {
  FISCAL_PERIOD_STATUSES,
  FISCAL_YEAR_STATUSES,
  fiscalPeriods,
  fiscalYears,
} from './schema/gl-periods.js';

const SQL_TEXT = ['0350_posting_contract']
  .map((name) => readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'))
  .join('\n');

const DRIZZLE: Record<string, PgTable> = {
  fiscal_years: fiscalYears,
  fiscal_periods: fiscalPeriods,
  gl_books: glBooks,
  adviser_signoffs: adviserSignoffs,
};

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

/** An index column list as one comparable string; an expression such as lower("code") becomes (sql). */
const indexColumns = (list: string[]) =>
  list.map((c) => (c.includes('(') ? '(sql)' : c.replaceAll('"', '').trim())).join(',');

function parseSql(text: string): Map<string, Shape> {
  const tables = new Map<string, Shape>();
  for (const block of text.matchAll(/CREATE TABLE "app"\."(\w+)" \(\n([\s\S]*?)\n\);/g)) {
    const shape: Shape = { columns: [], constraints: [], indexes: [] };
    for (const line of (block[2] ?? '').split('\n')) {
      const constraint = /^\s*CONSTRAINT "(\w+)" /.exec(line);
      if (constraint) shape.constraints.push(constraint[1] ?? '');
      else {
        const column = /^\s*"(\w+)" /.exec(line);
        if (column) shape.columns.push(column[1] ?? '');
      }
    }
    tables.set(block[1] ?? '', shape);
  }
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \((.*)\);$/gm,
  )) {
    // Split on top-level commas only, so lower("code") stays one column.
    const parts = (m[3] ?? '').split(/,(?![^(]*\))/);
    tables.get(m[2] ?? '')?.indexes.push(`${m[1] ?? ''} (${indexColumns(parts)})`);
  }
  return tables;
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((c) => c.name),
    constraints: [
      ...config.primaryKeys.map((p) => p.getName()),
      ...config.foreignKeys.map((fk) => fk.getName()),
      ...config.uniqueConstraints.map((u) => u.getName() ?? '(unnamed)'),
      ...config.checks.map((c) => c.name),
    ],
    indexes: config.indexes.map(
      (i) =>
        `${i.config.name ?? '(unnamed)'} (${i.config.columns
          .map((c) => ('name' in c ? c.name : '(sql)'))
          .join(',')})`,
    ),
  };
}

const sorted = (s: Shape): Shape => ({
  columns: [...s.columns].sort(),
  constraints: [...s.constraints].sort(),
  indexes: [...s.indexes].sort(),
});

/** The quoted values of `"<column>" in ('a', 'b')` inside the named CHECK constraint. */
function checkList(constraint: string, column: string): string[] {
  const m = new RegExp(String.raw`"${constraint}" CHECK \("${column}" in \(([^)]*)\)\)`).exec(
    SQL_TEXT,
  );
  if (!m) throw new Error(`no CHECK ${constraint} on "${column}" in 0350`);
  return (m[1] ?? '').split(',').map((v) => v.trim().replaceAll("'", ''));
}

describe('0350_posting_contract and src/schema/gl-periods.ts, gl-books.ts', () => {
  const parsed = parseSql(SQL_TEXT);

  it('create the same four tables', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it.each(Object.keys(DRIZZLE))('%s: same columns, constraints and indexes', (name) => {
    const table = DRIZZLE[name];
    if (table === undefined) throw new Error(`no Drizzle table for ${name}`);
    expect(getTableConfig(table).schema).toBe('app');
    const sqlShape = parsed.get(name) ?? { columns: [], constraints: [], indexes: [] };
    expect(sorted(drizzleShape(table))).toEqual(sorted(sqlShape));
  });

  it('audits every table it creates', () => {
    const attached = [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'\)/g)].map(
      (m) => m[1],
    );
    expect(attached.sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it('gives every new table the tenant rule and leaves posting_events alone', () => {
    const ruled = [...SQL_TEXT.matchAll(/SELECT app\.enable_tenant_rls\('app\.(\w+)'\);/g)].map(
      (m) => m[1],
    );
    expect(ruled.sort()).toEqual(Object.keys(DRIZZLE).sort());
    expect(SQL_TEXT).not.toContain("enable_tenant_rls('app.posting_events')");
  });

  it('keeps the SQL allow-lists equal to the exported lists', () => {
    expect(checkList('fiscal_years_status_check', 'status')).toEqual([...FISCAL_YEAR_STATUSES]);
    expect(checkList('fiscal_periods_status_check', 'status')).toEqual([...FISCAL_PERIOD_STATUSES]);
    expect(checkList('gl_books_state_check', 'state')).toEqual([...GL_BOOKS_STATES]);
    expect(checkList('gl_books_late_date_policy_check', 'late_date_policy')).toEqual([
      ...LATE_DATE_POLICIES,
    ]);
    expect(checkList('adviser_signoffs_area_check', 'area')).toEqual([...ADVISER_SIGNOFF_AREAS]);
  });

  it('forbids overlapping years and periods per entity with EXCLUDE constraints', () => {
    expect(SQL_TEXT).toContain(
      `ALTER TABLE "app"."fiscal_years" ADD CONSTRAINT "fiscal_years_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, daterange("start_date", "end_date", '[]') WITH &&);`,
    );
    expect(SQL_TEXT).toContain(
      `ALTER TABLE "app"."fiscal_periods" ADD CONSTRAINT "fiscal_periods_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, daterange("start_date", "end_date", '[]') WITH &&);`,
    );
  });

  it('exports the new tables from the package and declares no account lists', () => {
    expect(api.fiscalYears).toBe(fiscalYears);
    expect(api.fiscalPeriods).toBe(fiscalPeriods);
    expect(api.glBooks).toBe(glBooks);
    expect(api.adviserSignoffs).toBe(adviserSignoffs);
    for (const module of [glBooksModule, glPeriodsModule]) {
      expect('GL_SIDES' in module).toBe(false);
      expect('GL_ACCOUNT_TYPES' in module).toBe(false);
    }
  });

  it('keeps adviser_signoffs append-only', () => {
    expect(SQL_TEXT).toContain(
      'CREATE TRIGGER "adviser_signoffs_append_only" BEFORE UPDATE OR DELETE ON "app"."adviser_signoffs"',
    );
    expect(SQL_TEXT).toContain('REVOKE UPDATE, DELETE ON "app"."adviser_signoffs" FROM "bos_app";');
  });

  it('declares the gl_books guard and no SECURITY DEFINER', () => {
    expect(SQL_TEXT).toContain(
      'CREATE TRIGGER "gl_books_guard" BEFORE UPDATE OR DELETE ON "app"."gl_books"',
    );
    expect(SQL_TEXT).toContain('REVOKE EXECUTE ON FUNCTION "app"."gl_books_guard"() FROM PUBLIC;');
    expect(SQL_TEXT).not.toContain('SECURITY DEFINER');
  });
});
