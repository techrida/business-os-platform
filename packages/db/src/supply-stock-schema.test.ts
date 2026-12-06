// 0735_stock_movements and 0736_stock_balances (P7 unit S22), with src/schema/supply-stock.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/supply-stock-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the SQL, and the two idempotency keys are NULLS NOT DISTINCT;
//   * checkTenancy(), checkAudit() and checkRls() find nothing on the five tables;
//   * movements are append-only, and the app cannot write balances or cost pools itself;
//   * the triggers keep balances, reservations and cost pools, and refuse negative stock and over-reservation;
//   * an item with movements keeps its type, tracking and unit;
//   * another tenant sees no movement.
// Setup mirrors catalogue-schema.test.ts: migrate as bos_owner, write as bos_app with the acting entity set.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  stockBalances,
  stockBatches,
  stockItemCosts,
  stockMovements,
  stockReservations,
} from './schema/supply-stock.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = ['0735_stock_movements', '0736_stock_balances']
  .map((name) => readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'))
  .join('\n');

const DRIZZLE: Record<string, PgTable> = {
  stock_batches: stockBatches,
  stock_movements: stockMovements,
  stock_balances: stockBalances,
  stock_item_costs: stockItemCosts,
  stock_reservations: stockReservations,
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
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \(([^)]*)\)(?: WHERE .*)?;$/gm,
  )) {
    tables
      .get(m[2] ?? '')
      ?.indexes.push(`${m[1] ?? ''} (${indexColumns((m[3] ?? '').split(','))})`);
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
      ['bos.correlation_id', `supply-stock-test:${randomUUID()}`],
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

/** One tenant with the fixture rows every test uses: items, one warehouse with four locations, a staff user. */
interface World {
  scope: Scope;
  userId: string;
  items: { a: string; b: string; serial: string; batch: string; service: string };
  warehouseId: string;
  loc: { main: string; quarantine: string; transit: string; shelf: string };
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
    const item = (code: string, itemType: string, tracking: string) =>
      one(
        `INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
         VALUES ($1, $2, $2, $3, $4, $5, $6) RETURNING id`,
        [
          scope.tenantId,
          code,
          itemType,
          tracking,
          unitId,
          itemType === 'stock' ? categoryId : null,
        ],
      );
    const items = {
      a: await item('A', 'stock', 'none'),
      b: await item('B', 'stock', 'none'),
      serial: await item('SER', 'stock', 'serial'),
      batch: await item('BAT', 'stock', 'batch'),
      service: await item('SVC', 'service', 'none'),
    };
    const warehouseId = await one(
      `INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
       VALUES ($1, $2, 'WH', 'WH', true) RETURNING id`,
      [scope.tenantId, scope.organizationId],
    );
    const location = (code: string, kind: string) =>
      one(
        `INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
         VALUES ($1, $2, $3, $4, $4, $5) RETURNING id`,
        [scope.tenantId, scope.organizationId, warehouseId, code, kind],
      );
    const loc = {
      main: await location('MAIN', 'storage'),
      quarantine: await location('QUARANTINE', 'quarantine'),
      transit: await location('TRANSIT', 'transit'),
      shelf: await location('SHELF', 'storage'),
    };
    return { scope, userId, items, warehouseId, loc };
  });
}

interface MovementInput {
  item: string;
  type: string;
  quantity: string;
  value: string;
  location: string | null;
  batch?: string | null;
  sourceLine?: string;
  reverses?: string | null;
}

/** Inserts one movement as bos_app; answers its id and movement_seq. */
function insertMovement(
  w: World,
  m: MovementInput,
  c?: PoolClient,
): Promise<{ id: string; movement_seq: string }> {
  const write = async (client: PoolClient) =>
    (
      await client.query<{ id: string; movement_seq: string }>(
        `INSERT INTO app.stock_movements (tenant_id, organization_id, item_id, warehouse_id, location_id, batch_id,
           movement_type, quantity, value_npr, occurred_on, source_type, source_id, source_line_id,
           reverses_movement_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, DATE '2026-12-01', 'stock_adjustment', $10, $11, $12, $13)
         RETURNING id, movement_seq`,
        [
          w.scope.tenantId,
          w.scope.organizationId,
          m.item,
          m.location === null ? null : w.warehouseId,
          m.location,
          m.batch ?? null,
          m.type,
          m.quantity,
          m.value,
          randomUUID(),
          m.sourceLine ?? randomUUID(),
          m.reverses ?? null,
          w.userId,
        ],
      )
    ).rows[0] ?? { id: '', movement_seq: '' };
  return c ? write(c) : inTx(app, w.scope, write);
}

function reserve(w: World, location: string, quantity: string, line = randomUUID()) {
  return inTx(app, w.scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.stock_reservations (tenant_id, organization_id, source_type, source_id, source_line_id,
         item_id, warehouse_id, location_id, quantity, reserved_by)
       VALUES ($1, $2, 'delivery_order', $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [
        w.scope.tenantId,
        w.scope.organizationId,
        randomUUID(),
        line,
        w.items.a,
        w.warehouseId,
        location,
        quantity,
        w.userId,
      ],
    );
    return rows[0]?.id ?? '';
  });
}

async function balanceOf(w: World, item: string, location: string) {
  const { rows } = await inTx(app, w.scope, (c) =>
    c.query<{ quantity: string; reserved: string }>(
      `SELECT quantity, reserved FROM app.stock_balances
       WHERE tenant_id = $1 AND organization_id = $2 AND item_id = $3 AND location_id = $4 AND batch_id IS NULL`,
      [w.scope.tenantId, w.scope.organizationId, item, location],
    ),
  );
  return rows[0];
}

async function poolOf(w: World, item: string) {
  const { rows } = await inTx(app, w.scope, (c) =>
    c.query<{ quantity: string; value_npr: string; last_movement_seq: string }>(
      `SELECT quantity, value_npr, last_movement_seq FROM app.stock_item_costs
       WHERE tenant_id = $1 AND organization_id = $2 AND item_id = $3`,
      [w.scope.tenantId, w.scope.organizationId, item],
    ),
  );
  return rows[0];
}

const refused = (code: string, constraint?: string) =>
  constraint === undefined ? { code } : { code, constraint };

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain app.query() calls get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:supply-stock-test'],
    ['bos.correlation_id', 'supply-stock-test-0001'],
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
    const parsed = parseSql(SQL_TEXT);
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, name).toBe('app');
      const sqlShape = parsed.get(name) ?? { columns: [], constraints: [], indexes: [] };
      expect(sorted(drizzleShape(table)), name).toEqual(sorted(sqlShape));
    }
    const { rows } = await owner.query<{ name: string; nnd: boolean }>(
      `SELECT c.relname AS name, i.indnullsnotdistinct AS nnd
       FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
       WHERE c.relname IN ('stock_movements_tenant_org_source_unique',
                           'stock_balances_tenant_org_item_location_batch_unique')
       ORDER BY c.relname`,
    );
    expect(rows).toEqual([
      { name: 'stock_balances_tenant_org_item_location_batch_unique', nnd: true },
      { name: 'stock_movements_tenant_org_source_unique', nnd: true },
    ]);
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

describe('movements cannot be changed or removed', () => {
  it('movements cannot be changed or removed', async () => {
    const w = await newWorld();
    const { id } = await insertMovement(w, {
      item: w.items.a,
      type: 'receipt',
      quantity: '1',
      value: '10.00',
      location: w.loc.main,
    });
    for (const statement of [
      'UPDATE app.stock_movements SET quantity = 1 WHERE id = $1',
      'DELETE FROM app.stock_movements WHERE id = $1',
    ]) {
      await expect(inTx(app, w.scope, (c) => c.query(statement, [id]))).rejects.toMatchObject(
        refused('42501'),
      );
      await expect(inTx(owner, w.scope, (c) => c.query(statement, [id]))).rejects.toMatchObject(
        refused('23514', 'stock_movements_append_only'),
      );
    }
  });
});

describe('the app cannot write balances or cost pools directly', () => {
  it('the app cannot write balances or cost pools directly', async () => {
    const w = await newWorld();
    const { tenantId, organizationId } = w.scope;
    const statements: [string, unknown[]][] = [
      [
        `INSERT INTO app.stock_balances (tenant_id, organization_id, item_id, warehouse_id, location_id, quantity)
         VALUES ($1, $2, $3, $4, $5, 1)`,
        [tenantId, organizationId, w.items.a, w.warehouseId, w.loc.main],
      ],
      ['UPDATE app.stock_balances SET quantity = 1 WHERE tenant_id = $1', [tenantId]],
      ['DELETE FROM app.stock_balances WHERE tenant_id = $1', [tenantId]],
      [
        `INSERT INTO app.stock_item_costs (tenant_id, organization_id, item_id, quantity, value_npr, last_movement_seq)
         VALUES ($1, $2, $3, 1, 1, 1)`,
        [tenantId, organizationId, w.items.a],
      ],
      ['UPDATE app.stock_item_costs SET quantity = 1 WHERE tenant_id = $1', [tenantId]],
      ['DELETE FROM app.stock_item_costs WHERE tenant_id = $1', [tenantId]],
    ];
    for (const [text, values] of statements) {
      await expect(
        inTx(app, w.scope, (c) => c.query(text, values)),
        text,
      ).rejects.toMatchObject(refused('42501'));
    }
    for (const table of ['stock_balances', 'stock_item_costs']) {
      await expect(
        inTx(app, w.scope, (c) => c.query(`SELECT count(*) FROM app.${table}`)),
      ).resolves.toBeDefined();
    }
  });
});

describe('a movement keeps the balance and the cost pool', () => {
  it('a movement keeps the balance and the cost pool', async () => {
    const w = await newWorld();
    await insertMovement(w, {
      item: w.items.a,
      type: 'receipt',
      quantity: '10',
      value: '1000.00',
      location: w.loc.main,
    });
    const delivery = await insertMovement(w, {
      item: w.items.a,
      type: 'delivery',
      quantity: '-4',
      value: '-400.00',
      location: w.loc.main,
    });
    expect(await balanceOf(w, w.items.a, w.loc.main)).toEqual({
      quantity: '6.0000',
      reserved: '0.0000',
    });
    expect(await poolOf(w, w.items.a)).toEqual({
      quantity: '6.0000',
      value_npr: '600.00',
      last_movement_seq: delivery.movement_seq,
    });
    await insertMovement(w, {
      item: w.items.a,
      type: 'revaluation',
      quantity: '0',
      value: '12.00',
      location: null,
    });
    expect((await balanceOf(w, w.items.a, w.loc.main))?.quantity).toBe('6.0000');
    expect(await poolOf(w, w.items.a)).toMatchObject({ quantity: '6.0000', value_npr: '612.00' });
    // Moving the whole pool to another place leaves the pool as it was (no empty pool with a value in between).
    const line = randomUUID();
    await insertMovement(w, {
      item: w.items.a,
      type: 'transfer_out',
      quantity: '-6',
      value: '0',
      location: w.loc.main,
      sourceLine: line,
    });
    await insertMovement(w, {
      item: w.items.a,
      type: 'transfer_in',
      quantity: '6',
      value: '0',
      location: w.loc.shelf,
      sourceLine: line,
    });
    expect((await balanceOf(w, w.items.a, w.loc.main))?.quantity).toBe('0.0000');
    expect((await balanceOf(w, w.items.a, w.loc.shelf))?.quantity).toBe('6.0000');
    expect(await poolOf(w, w.items.a)).toMatchObject({ quantity: '6.0000', value_npr: '612.00' });
  });
});

describe('stock never goes negative', () => {
  it('stock never goes negative', async () => {
    const w = await newWorld();
    await insertMovement(w, {
      item: w.items.a,
      type: 'receipt',
      quantity: '6',
      value: '600.00',
      location: w.loc.main,
    });
    const short = refused('23514', 'stock_balances_quantity_check');
    await expect(
      insertMovement(w, {
        item: w.items.a,
        type: 'delivery',
        quantity: '-1',
        value: '-100.00',
        location: w.loc.shelf,
      }),
    ).rejects.toMatchObject(short);
    await expect(
      insertMovement(w, {
        item: w.items.a,
        type: 'delivery',
        quantity: '-7',
        value: '-600.00',
        location: w.loc.main,
      }),
    ).rejects.toMatchObject(short);
  });
});

describe('reserved cannot pass the quantity, and reservations only release', () => {
  it('reserved cannot pass the quantity, and reservations only release', async () => {
    const w = await newWorld();
    await insertMovement(w, {
      item: w.items.a,
      type: 'receipt',
      quantity: '6',
      value: '600.00',
      location: w.loc.main,
    });
    const line = randomUUID();
    const id = await reserve(w, w.loc.main, '6', line);
    expect((await balanceOf(w, w.items.a, w.loc.main))?.reserved).toBe('6.0000');
    const over = refused('23514', 'stock_balances_reserved_check');
    await expect(reserve(w, w.loc.main, '1')).rejects.toMatchObject(over);
    await expect(reserve(w, w.loc.shelf, '1')).rejects.toMatchObject(over);
    const guard = refused('23514', 'stock_reservations_guard');
    const run = (text: string) => inTx(app, w.scope, (c) => c.query(text, [id]));
    await expect(run('DELETE FROM app.stock_reservations WHERE id = $1')).rejects.toMatchObject(
      guard,
    );
    await expect(
      run('UPDATE app.stock_reservations SET quantity = 1 WHERE id = $1'),
    ).rejects.toMatchObject(guard);
    await expect(
      run(
        'UPDATE app.stock_reservations SET released_at = now(), id = gen_random_uuid() WHERE id = $1',
      ),
    ).rejects.toMatchObject(guard);
    // A reservation starts open: one born released would hold stock it can never give back.
    await expect(
      inTx(app, w.scope, (c) =>
        c.query(
          `INSERT INTO app.stock_reservations (tenant_id, organization_id, source_type, source_id, source_line_id,
             item_id, warehouse_id, location_id, quantity, reserved_by, released_at)
           SELECT tenant_id, organization_id, source_type, gen_random_uuid(), gen_random_uuid(),
             item_id, warehouse_id, location_id, 0.0001, reserved_by, now()
           FROM app.stock_reservations WHERE id = $1`,
          [id],
        ),
      ),
    ).rejects.toMatchObject(guard);
    await run('UPDATE app.stock_reservations SET released_at = now() WHERE id = $1');
    expect((await balanceOf(w, w.items.a, w.loc.main))?.reserved).toBe('0.0000');
    await expect(
      run('UPDATE app.stock_reservations SET released_at = now() WHERE id = $1'),
    ).rejects.toMatchObject(guard);
    await reserve(w, w.loc.main, '1', line);
    await expect(reserve(w, w.loc.main, '1', line)).rejects.toMatchObject(
      refused('23505', 'stock_reservations_tenant_org_source_line_open_unique'),
    );
  });
});

describe('the same movement key cannot post twice, with or without a batch', () => {
  it('the same movement key cannot post twice, with or without a batch', async () => {
    const w = await newWorld();
    const dup = refused('23505', 'stock_movements_tenant_org_source_unique');
    const line = randomUUID();
    const plain = {
      item: w.items.a,
      type: 'receipt',
      quantity: '1',
      value: '10.00',
      location: w.loc.main,
      sourceLine: line,
    };
    const first = await insertMovement(w, plain);
    await expect(insertMovement(w, plain)).rejects.toMatchObject(dup);

    const batchId = await inTx(app, w.scope, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO app.stock_batches (tenant_id, organization_id, item_id, batch_no)
         VALUES ($1, $2, $3, 'B-1') RETURNING id`,
        [w.scope.tenantId, w.scope.organizationId, w.items.batch],
      );
      return rows[0]?.id ?? '';
    });
    const batched = { ...plain, item: w.items.batch, batch: batchId, sourceLine: randomUUID() };
    await insertMovement(w, batched);
    await expect(insertMovement(w, batched)).rejects.toMatchObject(dup);

    await expect(insertMovement(w, { ...plain, reverses: first.id })).resolves.toMatchObject({
      id: expect.any(String) as string,
    });
  });
});

describe('movement checks refuse a wrong sign, a valued transfer and a placed revaluation', () => {
  it('movement checks refuse a wrong sign, a valued transfer and a placed revaluation', async () => {
    const w = await newWorld();
    const base = { item: w.items.a, location: w.loc.main };
    await expect(
      insertMovement(w, { ...base, type: 'receipt', quantity: '-1', value: '0' }),
    ).rejects.toMatchObject(refused('23514', 'stock_movements_sign_check'));
    await expect(
      insertMovement(w, { ...base, type: 'transfer_in', quantity: '1', value: '5.00' }),
    ).rejects.toMatchObject(refused('23514', 'stock_movements_transfer_value_check'));
    await expect(
      insertMovement(w, { ...base, type: 'revaluation', quantity: '0', value: '5.00' }),
    ).rejects.toMatchObject(refused('23514', 'stock_movements_place_check'));
    await expect(
      insertMovement(w, {
        ...base,
        location: null,
        type: 'revaluation',
        quantity: '1',
        value: '5.00',
      }),
    ).rejects.toMatchObject(refused('23514', 'stock_movements_quantity_check'));
  });
});

describe('an item with movements keeps its type, tracking and unit', () => {
  it('an item with movements keeps its type, tracking and unit', async () => {
    const w = await newWorld();
    await insertMovement(w, {
      item: w.items.a,
      type: 'receipt',
      quantity: '1',
      value: '10.00',
      location: w.loc.main,
    });
    const update = (text: string, item: string) => inTx(app, w.scope, (c) => c.query(text, [item]));
    await expect(
      update(`UPDATE app.catalog_items SET tracking = 'batch' WHERE id = $1`, w.items.a),
    ).rejects.toMatchObject(refused('23514', 'catalog_items_stock_guard'));
    await expect(
      update(`UPDATE app.catalog_items SET name = 'Renamed' WHERE id = $1`, w.items.a),
    ).resolves.toMatchObject({ rowCount: 1 });
    await expect(
      update(`UPDATE app.catalog_items SET tracking = 'batch' WHERE id = $1`, w.items.b),
    ).resolves.toMatchObject({ rowCount: 1 });
  });
});

describe('balances and pools equal the sum of movements after a random sequence', () => {
  it('balances and pools equal the sum of movements after a random sequence', async () => {
    const w = await newWorld();
    // A 32-bit LCG in integer arithmetic (a float product loses its low bits); the high bits are the random part.
    let s = 42;
    const next = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s >>> 8;
    };
    const kinds = { delivery: 0, transfer: 0, fullTransfer: 0, revaluation: 0, receipt: 0 };
    const items = [w.items.a, w.items.b];
    const places = [w.loc.main, w.loc.shelf];
    // Whole units and whole paisa, so the expected pool is exact.
    const onHand = new Map<string, number>();
    const pool = new Map(items.map((i) => [i, { quantity: 0, paisa: 0 }]));
    const at = (item: string, loc: string) => onHand.get(`${item}|${loc}`) ?? 0;
    const add = (item: string, loc: string, q: number) =>
      onHand.set(`${item}|${loc}`, at(item, loc) + q);
    const npr = (paisa: number) => (paisa / 100).toFixed(2);
    await inTx(app, w.scope, async (c) => {
      for (let n = 0; n < 300; n += 1) {
        const item = items[next() % 2] ?? w.items.a;
        const loc = places[next() % 2] ?? w.loc.main;
        const other = loc === w.loc.main ? w.loc.shelf : w.loc.main;
        const p = pool.get(item) ?? { quantity: 0, paisa: 0 };
        const kind = next() % 4;
        if (kind === 1 && at(item, loc) > 0) {
          const q = 1 + (next() % at(item, loc));
          kinds.delivery += 1;
          const paisa = q === p.quantity ? p.paisa : Math.floor((p.paisa * q) / p.quantity);
          await insertMovement(
            w,
            { item, type: 'delivery', quantity: String(-q), value: npr(-paisa), location: loc },
            c,
          );
          add(item, loc, -q);
          p.quantity -= q;
          p.paisa -= paisa;
        } else if (kind === 2 && at(item, loc) > 0) {
          const q = 1 + (next() % at(item, loc));
          kinds.transfer += 1;
          if (q === p.quantity) kinds.fullTransfer += 1;
          const line = randomUUID();
          await insertMovement(
            w,
            {
              item,
              type: 'transfer_out',
              quantity: String(-q),
              value: '0',
              location: loc,
              sourceLine: line,
            },
            c,
          );
          await insertMovement(
            w,
            {
              item,
              type: 'transfer_in',
              quantity: String(q),
              value: '0',
              location: other,
              sourceLine: line,
            },
            c,
          );
          add(item, loc, -q);
          add(item, other, q);
        } else if (kind === 3 && p.quantity > 0) {
          const paisa = 1 + (next() % 5000);
          kinds.revaluation += 1;
          await insertMovement(
            w,
            { item, type: 'revaluation', quantity: '0', value: npr(paisa), location: null },
            c,
          );
          p.paisa += paisa;
        } else {
          const q = 1 + (next() % 20);
          kinds.receipt += 1;
          const paisa = q * (100 + (next() % 50000));
          await insertMovement(
            w,
            { item, type: 'receipt', quantity: String(q), value: npr(paisa), location: loc },
            c,
          );
          add(item, loc, q);
          p.quantity += q;
          p.paisa += paisa;
        }
        pool.set(item, p);
      }
    });
    // The sequence must exercise every kind, including a transfer of an item's whole pool.
    for (const [kind, count] of Object.entries(kinds)) {
      expect(count, kind).toBeGreaterThan(kind === 'fullTransfer' ? 0 : 20);
    }
    const query = <T extends Record<string, unknown>>(text: string) =>
      inTx(app, w.scope, async (c) => (await c.query<T>(text, [w.scope.tenantId])).rows);
    const balances = await query<{
      item_id: string;
      location_id: string;
      quantity: string;
      summed: string;
    }>(
      `SELECT b.item_id, b.location_id, b.quantity::text,
              (SELECT coalesce(sum(m.quantity), 0)::numeric(18, 4)::text FROM app.stock_movements m
               WHERE m.tenant_id = b.tenant_id AND m.organization_id = b.organization_id AND m.item_id = b.item_id
                 AND m.location_id = b.location_id AND m.batch_id IS NOT DISTINCT FROM b.batch_id
                 AND m.movement_type <> 'revaluation') AS summed
       FROM app.stock_balances b WHERE b.tenant_id = $1`,
    );
    expect(balances.length).toBeGreaterThan(0);
    for (const b of balances) {
      expect(b.quantity, `${b.item_id} at ${b.location_id}`).toBe(b.summed);
      expect(Number(b.quantity)).toBe(at(b.item_id, b.location_id));
    }
    const pools = await query<{
      item_id: string;
      quantity: string;
      value_npr: string;
      q: string;
      v: string;
    }>(
      `SELECT k.item_id, k.quantity::text, k.value_npr::text,
              (SELECT sum(m.quantity)::numeric(18, 4)::text FROM app.stock_movements m
               WHERE m.tenant_id = k.tenant_id AND m.organization_id = k.organization_id AND m.item_id = k.item_id) AS q,
              (SELECT sum(m.value_npr)::numeric(18, 2)::text FROM app.stock_movements m
               WHERE m.tenant_id = k.tenant_id AND m.organization_id = k.organization_id AND m.item_id = k.item_id) AS v
       FROM app.stock_item_costs k WHERE k.tenant_id = $1`,
    );
    expect(pools).toHaveLength(2);
    for (const k of pools) {
      expect([k.quantity, k.value_npr], k.item_id).toEqual([k.q, k.v]);
      const expected = pool.get(k.item_id);
      expect([Number(k.quantity), k.value_npr]).toEqual([
        expected?.quantity,
        npr(expected?.paisa ?? 0),
      ]);
    }
  });
});

describe('the movements of another tenant are not visible', () => {
  it('the movements of another tenant are not visible', async () => {
    const a = await newWorld();
    const b = await newWorld();
    const receipt = {
      item: a.items.a,
      type: 'receipt',
      quantity: '1',
      value: '10.00',
      location: a.loc.main,
    };
    await insertMovement(a, receipt);
    const { rows } = await inTx(app, b.scope, (c) =>
      c.query<{ n: string }>(
        'SELECT count(*)::text AS n FROM app.stock_movements WHERE tenant_id = $1',
        [a.scope.tenantId],
      ),
    );
    expect(rows[0]?.n).toBe('0');
    // Tenant A's ids, written with tenant B's settings: the policy's WITH CHECK refuses the row.
    await expect(inTx(app, b.scope, (c) => insertMovement(a, receipt, c))).rejects.toMatchObject(
      refused('42501'),
    );
  });
});
