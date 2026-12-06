// Migration 0890 (C28) and its Drizzle table (src/schema/quotations.ts) describe the same thing: the same columns,
// the same named foreign keys, unique keys and checks, an append-only trigger, the audit hook and the tenant row
// rule. The tenancy and audit checkers (check-tenancy.test.ts, check-audit.test.ts) cover the table on a migrated
// database. No database needed: this reads the migration file.
// Run with: pnpm --filter @bos/db exec vitest run src/quotation-evidence-files-schema.test.ts
import { readFileSync } from 'node:fs';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { QUOTATION_EVIDENCE_KINDS, quotationEvidenceFiles } from './schema/quotations.js';

const TABLE = 'quotation_evidence_files';
const SQL_TEXT = readFileSync(
  new URL('../migrations/0890_quotation_evidence_files.sql', import.meta.url),
  'utf8',
);

/** The column names of the CREATE TABLE, in order. */
function sqlColumns(): string[] {
  const body = new RegExp(`CREATE TABLE "app"\\."${TABLE}" \\(([\\s\\S]*?)\\n\\);`).exec(
    SQL_TEXT,
  )?.[1];
  if (body === undefined) throw new Error(`no CREATE TABLE ${TABLE}`);
  return [...body.matchAll(/^\t"(\w+)" /gm)].map((m) => m[1]!);
}

const constraintNames = (): string[] =>
  [...SQL_TEXT.matchAll(/CONSTRAINT "(\w+)"/g)].map((m) => m[1]!).sort();

/** The SQL statements, without comment lines and breakpoints. */
const statements = (): string[] =>
  SQL_TEXT.split('--> statement-breakpoint')
    .map((part) =>
      part
        .split('\n')
        .filter((line) => !line.startsWith('--'))
        .join('\n')
        .trim(),
    )
    .filter((part) => part !== '');

describe('0890_quotation_evidence_files and its Drizzle table', () => {
  const config = getTableConfig(quotationEvidenceFiles);

  it('has the same columns', () => {
    expect(config.columns.map((c) => c.name).sort()).toEqual(sqlColumns().sort());
  });

  it('names the same keys and checks', () => {
    const drizzle = [
      ...config.foreignKeys.map((fk) => fk.getName()),
      ...config.uniqueConstraints.map((u) => u.name ?? ''),
      ...config.checks.map((c) => c.name),
    ];
    expect(drizzle.sort()).toEqual(constraintNames());
  });

  it('allows the three evidence kinds only', () => {
    const line = SQL_TEXT.split('\n').find((l) => l.includes(`CONSTRAINT "${TABLE}_kind_check"`));
    if (line === undefined) throw new Error(`no ${TABLE}_kind_check`);
    const words = [...line.matchAll(/'(\w+)'/g)].map((m) => m[1]!);
    expect(words.sort()).toEqual([...QUOTATION_EVIDENCE_KINDS].sort());
  });

  it('is append-only, audited and has the tenant rule as its last statement', () => {
    expect(SQL_TEXT).toContain(
      `CREATE TRIGGER "${TABLE}_append_only" BEFORE UPDATE OR DELETE ON "app"."${TABLE}"`,
    );
    expect(SQL_TEXT).toContain(`SELECT audit.attach('app.${TABLE}');`);
    const lines = SQL_TEXT.split('\n').filter((l) => l.trim() !== '');
    expect(lines.at(-1)).toBe(`SELECT app.enable_tenant_rls('app.${TABLE}');`);
    expect(statements()[0]).toBe(`SET LOCAL lock_timeout = '5s';`);
  });
});
