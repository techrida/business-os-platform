// 0720_warehouses (unit S21), with src/schema/supply-warehouses.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/warehouses-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the SQL (columns, constraints and indexes by name, partial indexes included);
//   * checkTenancy(), checkAudit() and checkRls() find nothing on the two tables;
//   * one default warehouse per entity, and a warehouse code is unique per entity ignoring case;
//   * one active quarantine and one active transit location per warehouse, and a default warehouse stays active.
// Setup mirrors company-accounts-schema.test.ts: migrate as bos_owner, write as bos_app with the acting entity set
// per transaction. The test database's entities are made after migration, so they start with no warehouse.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { warehouseLocations, warehouses } from './schema/supply-warehouses.js';
import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0720_warehouses.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = {
  warehouses,
  warehouse_locations: warehouseLocations,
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
  // A partial index ends with ` WHERE ...` before the semicolon.
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \(([^;]*?)\)(?: WHERE [^;]*)?;$/gm,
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

describe('0720_warehouses and src/schema/supply-warehouses.ts', () => {
  const parsed = parseSql(SQL_TEXT);

  it('the Drizzle tables describe the SQL', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, name).toBe('app');
      const sqlShape = parsed.get(name) ?? { columns: [], constraints: [], indexes: [] };
      expect(sorted(drizzleShape(table)), name).toEqual(sorted(sqlShape));
    }
    // Both partial indexes were read, so the WHERE form of the regex matched.
    expect(parsed.get('warehouses')?.indexes).toHaveLength(2);
    expect(parsed.get('warehouse_locations')?.indexes).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------------------------
// Against a migrated database
// ---------------------------------------------------------------------------------------------

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

/** Runs fn in one transaction on `pool`, with the actor, tenant and acting entity set (like withTx). */
async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:warehouses-test'],
      ['bos.correlation_id', `warehouses-test:${randomUUID()}`],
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

async function newScope(): Promise<Scope> {
  const { tenantId, organizationId } = await createTenantWithEntity(app);
  return { tenantId, organizationId };
}

/** A second legal entity of `tenantId`. */
async function insertEntity(tenantId: string): Promise<string> {
  const id = randomUUID();
  await app.query(
    `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
     VALUES ($1, $2, $1, $3, $3, $3, false)`,
    [id, tenantId, `E-${id}`],
  );
  return id;
}

function insertWarehouse(scope: Scope, code: string, isDefault: boolean): Promise<string> {
  return inTx(app, scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
       VALUES ($1, $2, $3, $3, $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, code, isDefault],
    );
    return rows[0]?.id ?? '';
  });
}

function insertLocation(
  scope: Scope,
  warehouseId: string,
  code: string,
  kind: string,
): Promise<string> {
  return inTx(app, scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
       VALUES ($1, $2, $3, $4, $4, $5) RETURNING id`,
      [scope.tenantId, scope.organizationId, warehouseId, code, kind],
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
    ['bos.actor_id', 'system:warehouses-test'],
    ['bos.correlation_id', 'warehouses-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    // Role settings are not inherited: the bypass test role (X-T06) needs the same test actor.
    await bosAdmin.query(
      `ALTER ROLE bos_app_bypass IN DATABASE ${testDb.name} SET ${key} = '${value}'`,
    );
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appBypassUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('warehouses on a migrated database', () => {
  it('tenancy, audit and row-level security checks find nothing', async () => {
    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = await checkRls(owner);
    expect(
      rls.filter((v) => v.table === 'app.warehouses' || v.table === 'app.warehouse_locations'),
    ).toEqual([]);
  });

  it('one default warehouse per entity, and the code is unique ignoring case', async () => {
    const a = await newScope();
    await insertWarehouse(a, 'MAIN', true);
    await expect(insertWarehouse(a, 'MAIN2', true)).rejects.toMatchObject({
      code: '23505',
      constraint: 'warehouses_tenant_org_default_unique',
    });
    await expect(insertWarehouse(a, 'main', false)).rejects.toMatchObject({
      code: '23505',
      constraint: 'warehouses_tenant_org_code_unique',
    });
    const b: Scope = { tenantId: a.tenantId, organizationId: await insertEntity(a.tenantId) };
    await expect(insertWarehouse(b, 'MAIN', true)).resolves.toMatch(/^[0-9a-f-]{36}$/);
  });

  it('one active quarantine and one active transit location per warehouse, and a default warehouse must be active', async () => {
    const scope = await newScope();
    const warehouseId = await insertWarehouse(scope, 'MAIN', true);
    const first = await insertLocation(scope, warehouseId, 'QUARANTINE', 'quarantine');
    await insertLocation(scope, warehouseId, 'TRANSIT', 'transit');
    await expect(insertLocation(scope, warehouseId, 'Q2', 'quarantine')).rejects.toMatchObject({
      code: '23505',
      constraint: 'warehouse_locations_tenant_org_warehouse_special_unique',
    });
    await expect(insertLocation(scope, warehouseId, 'T2', 'transit')).rejects.toMatchObject({
      code: '23505',
      constraint: 'warehouse_locations_tenant_org_warehouse_special_unique',
    });
    await inTx(app, scope, (c) =>
      c.query(`UPDATE app.warehouse_locations SET status = 'retired' WHERE id = $1`, [first]),
    );
    await expect(insertLocation(scope, warehouseId, 'Q2', 'quarantine')).resolves.toMatch(
      /^[0-9a-f-]{36}$/,
    );
    await expect(
      inTx(app, scope, (c) =>
        c.query(`UPDATE app.warehouses SET status = 'retired', retired_at = now() WHERE id = $1`, [
          warehouseId,
        ]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'warehouses_default_active_check' });
  });
});
