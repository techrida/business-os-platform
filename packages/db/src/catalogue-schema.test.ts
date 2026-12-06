// 0715_catalog_categories_items and 0716_catalog_item_prices (P7 unit S20), with src/schema/supply-catalogue.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/catalogue-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the SQL (columns, constraints, indexes by name);
//   * checkTenancy(), checkAudit() and checkRls() find nothing on the migrated schema;
//   * an item code is unique per tenant ignoring case, and tracking, category, HS code and standard cost follow
//     the item type;
//   * prices are append-only and unique per item, currency and start date.
// Setup mirrors company-accounts-schema.test.ts: migrate as bos_owner, write as bos_app with the tenant set.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { catalogCategories, catalogItemPrices, catalogItems } from './schema/supply-catalogue.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = ['0715_catalog_categories_items', '0716_catalog_item_prices']
  .map((name) => readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'))
  .join('\n');

const DRIZZLE: Record<string, PgTable> = {
  catalog_categories: catalogCategories,
  catalog_items: catalogItems,
  catalog_item_prices: catalogItemPrices,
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

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  idpOrgId: string;
}

/** Runs fn in one transaction on `pool`, with the actor and the tenant set (like withTx). */
async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:catalogue-schema-test'],
      ['bos.correlation_id', `catalogue-schema-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ]) {
      await c.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

interface ItemRefs {
  scope: Scope;
  unitId: string;
  categoryId: string;
}

/** A tenant with one unit and one category. */
async function newTenant(): Promise<ItemRefs> {
  const scope = await createTenantWithEntity(app);
  return inTx(app, scope, async (c) => {
    const unit = await c.query<{ id: string }>(
      `INSERT INTO app.sales_units (tenant_id, code) VALUES ($1, 'pcs') RETURNING id`,
      [scope.tenantId],
    );
    const category = await c.query<{ id: string }>(
      `INSERT INTO app.catalog_categories (tenant_id, code, name) VALUES ($1, 'HW', 'Hardware') RETURNING id`,
      [scope.tenantId],
    );
    return { scope, unitId: unit.rows[0]?.id ?? '', categoryId: category.rows[0]?.id ?? '' };
  });
}

interface ItemInput {
  code: string;
  itemType: 'stock' | 'non_stock' | 'service';
  tracking?: string;
  categoryId?: string | null;
  hsCode?: string | null;
  standardCost?: string | null;
}

async function insertItem(refs: ItemRefs, input: ItemInput): Promise<string> {
  return inTx(app, refs.scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.catalog_items
         (tenant_id, code, name, item_type, tracking, unit_id, category_id, hs_code, standard_cost)
       VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        refs.scope.tenantId,
        input.code,
        input.itemType,
        input.tracking ?? 'none',
        refs.unitId,
        input.categoryId === undefined ? refs.categoryId : input.categoryId,
        input.hsCode ?? null,
        input.standardCost ?? null,
      ],
    );
    return rows[0]?.id ?? '';
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain app.query() calls get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:catalogue-schema-test'],
    ['bos.correlation_id', 'catalogue-schema-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0715/0716 and src/schema/supply-catalogue.ts', () => {
  it('the Drizzle tables describe the SQL', () => {
    const parsed = parseSql(SQL_TEXT);
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, name).toBe('app');
      const sqlShape = parsed.get(name) ?? { columns: [], constraints: [], indexes: [] };
      expect(sorted(drizzleShape(table)), name).toEqual(sorted(sqlShape));
    }
  });

  it('tenancy, audit and row-level security checks find nothing', async () => {
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = await checkRls(owner);
    const ours = rls.filter((v) =>
      ['app.catalog_categories', 'app.catalog_items', 'app.catalog_item_prices'].includes(v.table),
    );
    expect(ours, describeRlsViolations(ours)).toEqual([]);
  });

  it('codes are unique ignoring case, and tracking and HS code follow the item type', async () => {
    const refs = await newTenant();
    await insertItem(refs, { code: 'ABC', itemType: 'stock' });
    await expect(insertItem(refs, { code: 'abc', itemType: 'stock' })).rejects.toMatchObject({
      code: '23505',
      constraint: 'catalog_items_tenant_code_unique',
    });
    await expect(
      insertItem(refs, { code: 'NS-1', itemType: 'non_stock', tracking: 'serial' }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'catalog_items_tracking_stock_check' });
    await expect(
      insertItem(refs, { code: 'ST-1', itemType: 'stock', categoryId: null }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'catalog_items_category_check' });
    await expect(
      insertItem(refs, { code: 'SV-1', itemType: 'service', hsCode: '8471' }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'catalog_items_hs_kind_check' });
    await expect(
      insertItem(refs, { code: 'ST-2', itemType: 'stock', standardCost: '10.00' }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'catalog_items_standard_cost_check' });
  });

  it('prices are append-only and unique per currency and date', async () => {
    const refs = await newTenant();
    const { userId } = await createStaffUser(app, refs.scope);
    const itemId = await insertItem(refs, { code: 'P-1', itemType: 'stock' });
    const insertPrice = () =>
      inTx(app, refs.scope, async (c) => {
        const { rows } = await c.query<{ id: string }>(
          `INSERT INTO app.catalog_item_prices (tenant_id, item_id, currency, unit_price, effective_from, created_by)
           VALUES ($1, $2, 'NPR', '100.00', '2026-01-01', $3) RETURNING id`,
          [refs.scope.tenantId, itemId, userId],
        );
        return rows[0]?.id ?? '';
      });
    const priceId = await insertPrice();
    await expect(insertPrice()).rejects.toMatchObject({
      code: '23505',
      constraint: 'catalog_item_prices_tenant_item_currency_from_unique',
    });
    await expect(
      inTx(app, refs.scope, (c) =>
        c.query(`UPDATE app.catalog_item_prices SET unit_price = '1.00' WHERE id = $1`, [priceId]),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'catalog_item_prices_append_only',
      message: 'catalog_item_prices: rows are append-only (UPDATE refused)',
    });
    await expect(
      inTx(app, refs.scope, (c) =>
        c.query('DELETE FROM app.catalog_item_prices WHERE id = $1', [priceId]),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'catalog_item_prices_append_only',
      message: 'catalog_item_prices: rows are append-only (DELETE refused)',
    });
  });
});
