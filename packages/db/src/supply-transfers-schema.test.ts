import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  stockTransferLines,
  stockTransferSerials,
  stockTransfers,
} from './schema/supply-transfers.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0770_stock_transfers.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = {
  stock_transfers: stockTransfers,
  stock_transfer_lines: stockTransferLines,
  stock_transfer_serials: stockTransferSerials,
};
const TABLES = Object.keys(DRIZZLE).map((table) => `app.${table}`);

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

const indexColumns = (list: string[]) =>
  list
    .map((column) => (column.includes('(') ? '(sql)' : column.replaceAll('"', '').trim()))
    .join(',');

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
  for (const match of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \(((?:[^()]|\([^()]*\))*)\);$/gm,
  )) {
    tables
      .get(match[2] ?? '')
      ?.indexes.push(`${match[1] ?? ''} (${indexColumns((match[3] ?? '').split(','))})`);
  }
  return tables;
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((column) => column.name),
    constraints: [
      ...config.foreignKeys.map((foreignKey) => foreignKey.getName()),
      ...config.uniqueConstraints.map((unique) => unique.getName() ?? '(unnamed)'),
      ...config.checks.map((check) => check.name),
    ],
    indexes: config.indexes.map(
      (index) =>
        `${index.config.name ?? '(unnamed)'} (${index.config.columns
          .map((column) => ('name' in column ? column.name : '(sql)'))
          .join(',')})`,
    ),
  };
}

const sorted = (shape: Shape): Shape => ({
  columns: [...shape.columns].sort(),
  constraints: [...shape.constraints].sort(),
  indexes: [...shape.indexes].sort(),
});

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

interface World {
  scope: Scope;
  userId: string;
  itemId: string;
  warehouseId: string;
  locationId: string;
}

async function inTx<T>(
  pool: Pool,
  scope: Scope,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'test'],
      ['bos.correlation_id', `supply-transfers-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ]) {
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function newWorld(): Promise<World> {
  const tenant = await createTenantWithEntity(app);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const { userId } = await createStaffUser(app, { ...scope, idpOrgId: tenant.idpOrgId });
  return inTx(owner, scope, async (client) => {
    const one = async (query: string, values: unknown[]): Promise<string> =>
      (await client.query<{ id: string }>(query, values)).rows[0]?.id ?? '';
    const unitId = await one(
      `INSERT INTO app.sales_units (tenant_id, code) VALUES ($1, 'pcs') RETURNING id`,
      [scope.tenantId],
    );
    const categoryId = await one(
      `INSERT INTO app.catalog_categories (tenant_id, code, name) VALUES ($1, 'HW', 'Hardware') RETURNING id`,
      [scope.tenantId],
    );
    const itemId = await one(
      `INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
       VALUES ($1, 'CAB', 'CAB', 'stock', 'none', $2, $3) RETURNING id`,
      [scope.tenantId, unitId, categoryId],
    );
    const warehouseId = await one(
      `INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
       VALUES ($1, $2, 'WH', 'WH', true) RETURNING id`,
      [scope.tenantId, scope.organizationId],
    );
    const locationId = await one(
      `INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
       VALUES ($1, $2, $3, 'MAIN', 'MAIN', 'storage') RETURNING id`,
      [scope.tenantId, scope.organizationId, warehouseId],
    );
    return { scope, userId, itemId, warehouseId, locationId };
  });
}

async function insertDraft(w: World): Promise<string> {
  const { rows } = await inTx(app, w.scope, (client) =>
    client.query<{ id: string }>(
      `INSERT INTO app.stock_transfers (tenant_id, organization_id, from_warehouse_id, to_warehouse_id, created_by)
       VALUES ($1, $2, $3, $3, $4) RETURNING id`,
      [w.scope.tenantId, w.scope.organizationId, w.warehouseId, w.userId],
    ),
  );
  return rows[0]?.id ?? '';
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:supply-transfers-test'],
    ['bos.correlation_id', 'supply-transfers-test-0001'],
  ]) {
    await admin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
  }
  await admin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 4 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('the Drizzle tables describe the SQL', () => {
  it('the Drizzle tables describe the SQL', () => {
    const parsed = parseSql(SQL_TEXT);
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, name).toBe('app');
      const sqlShape = parsed.get(name) ?? { columns: [], constraints: [], indexes: [] };
      expect(sorted(drizzleShape(table)), name).toEqual(sorted(sqlShape));
    }
  });
});

describe('tenancy, audit and row-level security checks find nothing', () => {
  it('tenancy, audit and row-level security checks find nothing', async () => {
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = (await checkRls(owner)).filter((violation) => TABLES.includes(violation.table));
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });
});

describe('the transfer checks refuse a dispatched transfer without a number and a line to its own place', () => {
  it('the transfer checks refuse a dispatched transfer without a number and a line to its own place', async () => {
    const w = await newWorld();
    const dispatchedWithoutNumber = inTx(app, w.scope, (client) =>
      client.query(
        `INSERT INTO app.stock_transfers
           (tenant_id, organization_id, from_warehouse_id, to_warehouse_id, status, dispatched_on,
            dispatched_at, dispatched_by, created_by)
         VALUES ($1, $2, $3, $3, 'dispatched', '2026-12-14', now(), $4, $4)`,
        [w.scope.tenantId, w.scope.organizationId, w.warehouseId, w.userId],
      ),
    );
    await expect(dispatchedWithoutNumber).rejects.toMatchObject({
      code: '23514',
      constraint: 'stock_transfers_number_status_check',
    });

    const receivedBeforeDispatch = inTx(app, w.scope, (client) =>
      client.query(
        `INSERT INTO app.stock_transfers
           (tenant_id, organization_id, from_warehouse_id, to_warehouse_id, status, dispatched_on,
            dispatched_at, dispatched_by, received_on, received_at, received_by, created_by,
            number, number_seq, fiscal_year)
         VALUES ($1, $2, $3, $3, 'received', '2026-12-14', now(), $4, '2026-12-13', now(), $4, $4,
                 'TRF-D3-1', 1, '2083')`,
        [w.scope.tenantId, w.scope.organizationId, w.warehouseId, w.userId],
      ),
    );
    await expect(receivedBeforeDispatch).rejects.toMatchObject({
      code: '23514',
      constraint: 'stock_transfers_dates_check',
    });

    const transferId = await insertDraft(w);
    const lineToSameLocation = inTx(app, w.scope, (client) =>
      client.query(
        `INSERT INTO app.stock_transfer_lines
           (tenant_id, organization_id, stock_transfer_id, line_no, item_id, from_location_id,
            to_location_id, quantity)
         VALUES ($1, $2, $3, 1, $4, $5, $5, 1)`,
        [w.scope.tenantId, w.scope.organizationId, transferId, w.itemId, w.locationId],
      ),
    );
    await expect(lineToSameLocation).rejects.toMatchObject({
      code: '23514',
      constraint: 'stock_transfer_lines_location_check',
    });

    const zeroQuantity = inTx(app, w.scope, (client) =>
      client.query(
        `INSERT INTO app.stock_transfer_lines
           (tenant_id, organization_id, stock_transfer_id, line_no, item_id, from_location_id, quantity)
         VALUES ($1, $2, $3, 2, $4, $5, 0)`,
        [w.scope.tenantId, w.scope.organizationId, transferId, w.itemId, w.locationId],
      ),
    );
    await expect(zeroQuantity).rejects.toMatchObject({
      code: '23514',
      constraint: 'stock_transfer_lines_quantity_check',
    });
  });
});
