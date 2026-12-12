// 0750_stock_serials (P7 unit S24), with src/schema/supply-serials.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/supply-serials-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the SQL, and the live-serial key is on lower(serial_no);
//   * checkTenancy(), checkAudit() and checkRls() find nothing on the three tables;
//   * a serial number is unique per item ignoring case;
//   * status and place agree, and customer_party_kind is generated;
//   * history and movement links are append-only.
// Setup mirrors supply-stock-schema.test.ts: migrate as bos_owner, write as bos_app with the acting entity set.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { stockMovementSerials, stockSerialEvents, stockSerials } from './schema/supply-serials.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0750_stock_serials.sql', import.meta.url),
  'utf8',
);

/** 0760 (P7 S28): the serial-to-delivery-line key; only that statement belongs to this group. */
const DELIVERY_SQL = readFileSync(
  new URL('../migrations/0760_delivery_orders.sql', import.meta.url),
  'utf8',
)
  .split('\n')
  .filter((line) => line.includes('ALTER TABLE "app"."stock_serials"'))
  .join('\n');

const DRIZZLE: Record<string, PgTable> = {
  stock_serials: stockSerials,
  stock_serial_events: stockSerialEvents,
  stock_movement_serials: stockMovementSerials,
};
const TABLES = Object.keys(DRIZZLE).map((t) => `app.${t}`);

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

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
  // The column list may hold one expression with its own parentheses: lower("serial_no").
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \(((?:[^()]|\([^()]*\))*)\);$/gm,
  )) {
    tables
      .get(m[2] ?? '')
      ?.indexes.push(`${m[1] ?? ''} (${indexColumns((m[3] ?? '').split(','))})`);
  }
  for (const m of text.matchAll(/ALTER TABLE "app"\."(\w+)"\s+ADD CONSTRAINT "(\w+)" (.*);$/gm)) {
    tables.get(m[1] ?? '')?.constraints.push(m[2] ?? '');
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
}

/** Runs fn in one transaction on `pool`, with the actor and acting entity set (like withTx). */
async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'test'],
      ['bos.correlation_id', `supply-serials-test:${randomUUID()}`],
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

/** One tenant with two serial items, one warehouse with a MAIN location and a staff user. */
interface World {
  scope: Scope;
  userId: string;
  lap: string;
  other: string;
  warehouseId: string;
  main: string;
}

async function newWorld(): Promise<World> {
  const tenant = await createTenantWithEntity(app);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const { userId } = await createStaffUser(app, { ...scope, idpOrgId: tenant.idpOrgId });
  return inTx(owner, scope, async (c) => {
    const one = async (text: string, values: unknown[]): Promise<string> =>
      (await c.query<{ id: string }>(text, values)).rows[0]?.id ?? '';
    const unitId = await one(
      `INSERT INTO app.sales_units (tenant_id, code) VALUES ($1, 'pcs') RETURNING id`,
      [scope.tenantId],
    );
    const categoryId = await one(
      `INSERT INTO app.catalog_categories (tenant_id, code, name) VALUES ($1, 'HW', 'Hardware') RETURNING id`,
      [scope.tenantId],
    );
    const item = (code: string) =>
      one(
        `INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
         VALUES ($1, $2, $2, 'stock', 'serial', $3, $4) RETURNING id`,
        [scope.tenantId, code, unitId, categoryId],
      );
    const lap = await item('LAP');
    const other = await item('PHN');
    const warehouseId = await one(
      `INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
       VALUES ($1, $2, 'WH', 'WH', true) RETURNING id`,
      [scope.tenantId, scope.organizationId],
    );
    const main = await one(
      `INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
       VALUES ($1, $2, $3, 'MAIN', 'MAIN', 'storage') RETURNING id`,
      [scope.tenantId, scope.organizationId, warehouseId],
    );
    return { scope, userId, lap, other, warehouseId, main };
  });
}

interface UnitInput {
  item: string;
  serialNo: string;
  status?: string;
  placed?: boolean;
}

/** Inserts one unit as bos_app; answers its id. */
function insertUnit(w: World, u: UnitInput): Promise<string> {
  const placed = u.placed ?? true;
  return inTx(app, w.scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.stock_serials (tenant_id, organization_id, item_id, serial_no, status, warehouse_id,
         location_id, cost_npr)
       VALUES ($1, $2, $3, $4, $5, $6, $7, '100.00') RETURNING id`,
      [
        w.scope.tenantId,
        w.scope.organizationId,
        u.item,
        u.serialNo,
        u.status ?? 'in_stock',
        placed ? w.warehouseId : null,
        placed ? w.main : null,
      ],
    );
    return rows[0]?.id ?? '';
  });
}

const refused = (code: string, constraint?: string) =>
  constraint === undefined ? { code } : { code, constraint };

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain app.query() calls get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:supply-serials-test'],
    ['bos.correlation_id', 'supply-serials-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 4 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('the Drizzle tables describe the SQL', () => {
  it('the Drizzle tables describe the SQL', async () => {
    const parsed = parseSql(`${SQL_TEXT}\n${DELIVERY_SQL}`);
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, name).toBe('app');
      const sqlShape = parsed.get(name) ?? { columns: [], constraints: [], indexes: [] };
      expect(sorted(drizzleShape(table)), name).toEqual(sorted(sqlShape));
    }
    const key = getTableConfig(stockSerials).foreignKeys.find(
      (fk) => fk.getName() === 'stock_serials_delivery_order_line_fk',
    );
    expect(key, 'the Drizzle key is declared').toBeDefined();
    const definition = /FOREIGN KEY \(([^)]*)\) REFERENCES "app"\."(\w+)"\(([^)]*)\)/.exec(
      DELIVERY_SQL,
    );
    expect(definition, '0760 adds the serial-to-line key').not.toBeNull();
    const names = (list: string) => list.replaceAll('"', '').replaceAll(' ', '');
    expect(
      key
        ?.reference()
        .columns.map((c) => c.name)
        .join(','),
    ).toBe(names(definition?.[1] ?? ''));
    expect(getTableConfig(key?.reference().foreignTable as PgTable).name).toBe(definition?.[2]);
    expect(
      key
        ?.reference()
        .foreignColumns.map((c) => c.name)
        .join(','),
    ).toBe(names(definition?.[3] ?? ''));
    const { rows } = await owner.query<{ def: string }>(
      `SELECT pg_get_indexdef(c.oid) AS def FROM pg_class c
       WHERE c.relname = 'stock_serials_tenant_org_item_serial_unique'`,
    );
    expect(rows[0]?.def).toContain('lower(serial_no)');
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
describe('a live serial number is unique per item ignoring case', () => {
  it('a live serial number is unique per item ignoring case', async () => {
    const w = await newWorld();
    await insertUnit(w, { item: w.lap, serialNo: 'ABC-1' });
    await expect(insertUnit(w, { item: w.lap, serialNo: 'abc-1' })).rejects.toMatchObject(
      refused('23505', 'stock_serials_tenant_org_item_serial_unique'),
    );
    await expect(insertUnit(w, { item: w.other, serialNo: 'ABC-1' })).resolves.toMatch(
      /^[0-9a-f-]{36}$/,
    );
  });
});
describe('status and place agree', () => {
  it('status and place agree', async () => {
    const w = await newWorld();
    await expect(
      insertUnit(w, { item: w.lap, serialNo: 'P-1', status: 'in_stock', placed: false }),
    ).rejects.toMatchObject(refused('23514', 'stock_serials_location_check'));
    await expect(
      insertUnit(w, { item: w.lap, serialNo: 'P-2', status: 'delivered', placed: true }),
    ).rejects.toMatchObject(refused('23514', 'stock_serials_location_check'));
    await expect(
      inTx(app, w.scope, (c) =>
        c.query(
          `INSERT INTO app.stock_serials (tenant_id, organization_id, item_id, serial_no, status, cost_npr,
             customer_party_kind)
           VALUES ($1, $2, $3, 'P-3', 'delivered', '1.00', 'customer')`,
          [w.scope.tenantId, w.scope.organizationId, w.lap],
        ),
      ),
    ).rejects.toMatchObject(refused('428C9'));
  });
});
describe('history and movement links are append-only', () => {
  it('history and movement links are append-only', async () => {
    const w = await newWorld();
    const serialId = await insertUnit(w, { item: w.lap, serialNo: 'H-1' });
    const { eventId, linkId } = await inTx(app, w.scope, async (c) => {
      const movement = await c.query<{ id: string }>(
        `INSERT INTO app.stock_movements (tenant_id, organization_id, item_id, warehouse_id, location_id,
           movement_type, quantity, value_npr, occurred_on, source_type, source_id, source_line_id, created_by)
         VALUES ($1, $2, $3, $4, $5, 'receipt', 1, '100.00', DATE '2026-12-01', 'stock_adjustment', $6, $7, $8)
         RETURNING id`,
        [
          w.scope.tenantId,
          w.scope.organizationId,
          w.lap,
          w.warehouseId,
          w.main,
          randomUUID(),
          randomUUID(),
          w.userId,
        ],
      );
      const movementId = movement.rows[0]?.id ?? '';
      const event = await c.query<{ id: string }>(
        `INSERT INTO app.stock_serial_events (tenant_id, organization_id, serial_id, from_status, to_status,
           movement_id, document_type, document_id, changed_by)
         VALUES ($1, $2, $3, NULL, 'in_stock', $4, 'stock_adjustment', $5, $6) RETURNING id`,
        [w.scope.tenantId, w.scope.organizationId, serialId, movementId, randomUUID(), w.userId],
      );
      const link = await c.query<{ id: string }>(
        `INSERT INTO app.stock_movement_serials (tenant_id, organization_id, movement_id, serial_id)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [w.scope.tenantId, w.scope.organizationId, movementId, serialId],
      );
      return { eventId: event.rows[0]?.id ?? '', linkId: link.rows[0]?.id ?? '' };
    });
    for (const [table, column, id] of [
      ['stock_serial_events', 'changed_at', eventId],
      ['stock_movement_serials', 'created_at', linkId],
    ] as const) {
      for (const statement of [
        `UPDATE app.${table} SET ${column} = ${column} WHERE id = $1`,
        `DELETE FROM app.${table} WHERE id = $1`,
      ]) {
        await expect(inTx(app, w.scope, (c) => c.query(statement, [id]))).rejects.toMatchObject(
          refused('42501'),
        );
        await expect(inTx(owner, w.scope, (c) => c.query(statement, [id]))).rejects.toMatchObject(
          refused('23514', `${table}_append_only`),
        );
      }
    }
  });
});
