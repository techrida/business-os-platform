// 0800_stock_import_batches and src/schema/supply-imports.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/supply-imports-schema.test.ts
// This file checks that the Drizzle shape stays aligned with the hand-written SQL migration.
import { readFileSync } from 'node:fs';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import {
  STOCK_IMPORT_KINDS,
  STOCK_IMPORT_STATUSES,
  stockImportBatches,
} from './schema/supply-imports.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0800_stock_import_batches.sql', import.meta.url),
  'utf8',
);
const tableSql =
  /CREATE TABLE "app"\."stock_import_batches" \(\n([\s\S]*?)\n\);/.exec(SQL_TEXT)?.[1] ?? '';

describe('0800_stock_import_batches and src/schema/supply-imports.ts', () => {
  it('has the same columns, constraints and indexes', () => {
    const config = getTableConfig(stockImportBatches);
    const sqlColumns = [...tableSql.matchAll(/^\s*"(\w+)" /gm)].map((m) => m[1] ?? '').sort();
    const sqlConstraints = [...tableSql.matchAll(/CONSTRAINT "(\w+)" /g)]
      .map((m) => m[1] ?? '')
      .sort();
    const drizzleConstraints = [
      ...config.foreignKeys.map((fk) => fk.getName()),
      ...config.uniqueConstraints.map((constraint) => constraint.getName() ?? '(unnamed)'),
      ...config.checks.map((constraint) => constraint.name),
    ].sort();

    expect(config.schema).toBe('app');
    expect(config.columns.map((column) => column.name).sort()).toEqual(sqlColumns);
    expect(drizzleConstraints).toEqual(sqlConstraints);
    expect(config.indexes.map((index) => index.config.name)).toEqual([
      'stock_import_batches_tenant_org_kind_created_idx',
    ]);
    expect(SQL_TEXT).toContain(
      'CREATE INDEX "stock_import_batches_tenant_org_kind_created_idx" ON "app"."stock_import_batches" USING btree ("tenant_id","organization_id","kind","created_at");',
    );
  });

  it('keeps the enum checks, sensitive audit exclusion and tenant policy in the migration', () => {
    expect(SQL_TEXT).toContain(
      `CONSTRAINT "stock_import_batches_kind_check" CHECK ("kind" in ('${STOCK_IMPORT_KINDS.join("', '")}'))`,
    );
    expect(SQL_TEXT).toContain(
      `CONSTRAINT "stock_import_batches_status_check" CHECK ("status" in ('${STOCK_IMPORT_STATUSES.join("', '")}'))`,
    );
    expect(SQL_TEXT).toContain("SELECT audit.attach('app.stock_import_batches', ARRAY['rows']);");
    expect(SQL_TEXT).toContain("SELECT app.enable_tenant_rls('app.stock_import_batches');");
  });
});
