// 0760_delivery_orders (P7 unit S28), with src/schema/supply-deliveries.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/supply-deliveries-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the SQL: the same columns, constraints and indexes by name;
//   * the key on sales_order_lines and the NOT VALID serial key exist with the columns and target they name;
//   * the per-line delivery view exists and is security_invoker;
//   * checkTenancy(), checkAudit() and checkRls() find nothing on the three tables.
// Setup mirrors company-accounts-schema.test.ts: migrate as bos_owner, read as bos_owner.
import { existsSync, readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  deliveryOrderLines,
  deliveryOrderSerials,
  deliveryOrders,
} from './schema/supply-deliveries.js';
import {
  drizzleShape,
  emptyTableShape,
  parseSql,
  sortedTableShape,
} from './testing/schema-shape.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0760_delivery_orders.sql', import.meta.url),
  'utf8',
);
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

const DRIZZLE: Record<string, PgTable> = {
  delivery_orders: deliveryOrders,
  delivery_order_lines: deliveryOrderLines,
  delivery_order_serials: deliveryOrderSerials,
};
const TABLES = Object.keys(DRIZZLE).map((t) => `app.${t}`);

let testDb: TestDatabase;
let owner: Pool;

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
});

afterAll(async () => {
  await owner?.end();
  await testDb?.drop();
});

describe('the Drizzle tables describe the SQL', () => {
  it('the Drizzle tables describe the SQL', async () => {
    const parsed = parseSql(
      HAS_UNIFY
        ? `${SQL_TEXT}\n${stripCreateTables(UNIFY_SQL)}\n${stripCreateTables(CLEANUP_SQL)}`
        : SQL_TEXT,
      { includeColumnTypes: false, alterMode: 'existing' },
    );
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, name).toBe('app');
      expect(sortedTableShape(drizzleShape(table, { includeColumnTypes: false })), name).toEqual(
        sortedTableShape(parsed.get(name) ?? emptyTableShape()),
      );
    }

    // The two keys 0760 adds to tables that already have rows, with the columns and target they name.
    const key = async (table: string, name: string) =>
      (
        await owner.query<{ def: string; validated: boolean }>(
          `SELECT pg_get_constraintdef(c.oid) AS def, c.convalidated AS validated
             FROM pg_constraint c
             JOIN pg_class t ON t.oid = c.conrelid
             JOIN pg_namespace n ON n.oid = t.relnamespace
            WHERE n.nspname = 'app' AND t.relname = $1 AND c.conname = $2`,
          [table, name],
        )
      ).rows[0];
    expect(
      await key('sales_order_lines', 'sales_order_lines_tenant_org_so_id_unique'),
    ).toMatchObject({
      def: 'UNIQUE (tenant_id, organization_id, sales_order_id, id)',
    });
    const serialKey = await key('stock_serials', 'stock_serials_delivery_order_line_fk');
    expect(serialKey?.def).toContain(
      'FOREIGN KEY (tenant_id, organization_id, delivery_order_line_id)',
    );
    expect(serialKey?.def).toContain('delivery_order_lines(tenant_id, organization_id, id)');
    expect(serialKey?.validated).toBe(true);

    const { rows } = await owner.query<{ reloptions: string[] }>(
      `SELECT c.reloptions
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'app' AND c.relname = 'v_sales_order_line_delivery' AND c.relkind = 'v'`,
    );
    expect(rows[0]?.reloptions).toContain('security_invoker=true');
  });
});

describe('tenancy, audit and row-level security checks find nothing', () => {
  it('tenancy, audit and row-level security checks find nothing', async () => {
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = (await checkRls(owner)).filter((v) => TABLES.includes(v.table));
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });
});
