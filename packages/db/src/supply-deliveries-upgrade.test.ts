// 0760_delivery_orders (P7 S28): the key from stock_serials to delivery order lines. Proven on a database upgraded
// step by step (migrated to just before 0760, a serial with an arbitrary delivery link and its history written, then
// 0760 applied) and on a fresh install. The old value and history stay; the upgraded key is left NOT VALID, while a
// clean install validates it. Both refuse a new nonexistent or wrong-entity link (23503).
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createParty, createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0760_delivery_orders';
const KEY = 'stock_serials_delivery_order_line_fk';
const POOL_OPTIONS =
  '-c bos.actor_kind=system -c bos.actor_id=delivery-upgrade-test -c bos.correlation_id=test';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}
interface Scope {
  tenantId: string;
  organizationId: string;
}

/** One database with the rows the tests read. */
interface World {
  pool: Pool;
  scope: Scope;
  otherOrganizationId: string;
  userId: string;
  itemId: string;
  danglingSerialId: string;
  danglingLink: string | null;
  otherEntitySerialId: string;
  lineId: string;
}

/** Runs fn in one transaction, with `organizationId` as the acting entity (like withTx). */
async function inTx<T>(
  pool: Pool,
  organizationId: string,
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('bos.organization_id', $1, true)`, [organizationId]);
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

/** One statement in `scope`'s entity; returns the first row's id when the statement has RETURNING id. */
async function exec(
  pool: Pool,
  scope: Scope,
  sql: string,
  params: unknown[] = [],
): Promise<string> {
  return inTx(pool, scope.organizationId, async (c) => {
    const { rows } = await c.query<{ id?: string }>(sql, params);
    return rows[0]?.id ?? '';
  });
}

/** One tenant, a second entity of it and a stock item (tenant-level) the serials name. */
async function newWorld(
  pool: Pool,
  options: { legacyLink: boolean } = { legacyLink: true },
): Promise<Omit<World, 'lineId'>> {
  const tenant = await createTenantWithEntity(pool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const otherOrganizationId = randomUUID();
  await exec(
    pool,
    scope,
    `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
     VALUES ($1, $2, $1, $3, $3, $3, false)`,
    [otherOrganizationId, scope.tenantId, `E-${otherOrganizationId.slice(0, 8)}`],
  );
  const { userId } = await createStaffUser(pool, {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    idpOrgId: tenant.idpOrgId,
  });
  const unitId = await exec(
    pool,
    scope,
    `INSERT INTO app.sales_units (tenant_id, code) VALUES ($1, $2) RETURNING id`,
    [scope.tenantId, `U-${randomUUID().slice(0, 8)}`],
  );
  const itemId = await exec(
    pool,
    scope,
    `INSERT INTO app.catalog_items (tenant_id, code, name, item_type, unit_id)
     VALUES ($1, $2, 'Router', 'non_stock', $3) RETURNING id`,
    [scope.tenantId, `ITEM-${randomUUID().slice(0, 8)}`, unitId],
  );
  const danglingLink = options.legacyLink ? randomUUID() : null;
  const danglingSerialId = await exec(
    pool,
    scope,
    `INSERT INTO app.stock_serials
       (tenant_id, organization_id, item_id, serial_no, status, cost_npr, delivery_order_line_id)
     VALUES ($1, $2, $3, $4, 'delivered', '100.00', $5) RETURNING id`,
    [scope.tenantId, scope.organizationId, itemId, `SN-${randomUUID().slice(0, 8)}`, danglingLink],
  );
  await exec(
    pool,
    scope,
    `INSERT INTO app.stock_serial_events
       (tenant_id, organization_id, serial_id, to_status, document_type, document_id, changed_by)
     VALUES ($1, $2, $3, 'delivered', 'delivery_order', $4, $5)`,
    [scope.tenantId, scope.organizationId, danglingSerialId, danglingLink ?? randomUUID(), userId],
  );
  const otherEntitySerialId = await exec(
    pool,
    scope,
    `INSERT INTO app.stock_serials (tenant_id, organization_id, item_id, serial_no, status, cost_npr)
     VALUES ($1, $2, $3, $4, 'delivered', '100.00') RETURNING id`,
    [scope.tenantId, otherOrganizationId, itemId, `SN-${randomUUID().slice(0, 8)}`],
  );
  return {
    pool,
    scope,
    otherOrganizationId,
    userId,
    itemId,
    danglingSerialId,
    danglingLink,
    otherEntitySerialId,
  };
}

/** A catalogue item, its customer, a draft order with one line of 10 and a delivery order line of 2. */
async function insertDeliveryLine(world: World): Promise<string> {
  const { pool, scope, itemId } = world;
  const tax = await exec(
    pool,
    scope,
    `INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
     VALUES ($1, $2, 'VAT 13%', 'vat', 1300, true, '2026-01-01') RETURNING id`,
    [scope.tenantId, `VAT13-${randomUUID().slice(0, 8)}`],
  );
  const { partyId } = await createParty(pool, {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    kind: 'customer',
  });
  await exec(
    pool,
    scope,
    `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, address_line, address_city)
     VALUES ($1, $2, $3, 'Acme Pvt. Ltd.', 'acme', 'Durbar Marg 1', 'Kathmandu')`,
    [partyId, scope.tenantId, `CUS-${partyId.slice(0, 8)}`],
  );
  const opportunityId = await exec(
    pool,
    scope,
    `INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id)
     VALUES ($1, $2, $3, 'Acme website', $4) RETURNING id`,
    [scope.tenantId, scope.organizationId, `DEAL-${randomUUID().slice(0, 8)}`, partyId],
  );
  const quotationId = await exec(
    pool,
    scope,
    `INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [
      scope.tenantId,
      scope.organizationId,
      `QT-${randomUUID().slice(0, 8)}`,
      partyId,
      opportunityId,
    ],
  );
  const versionId = await exec(
    pool,
    scope,
    `INSERT INTO app.quotation_versions
       (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until)
     VALUES ($1, $2, $3, 1, 'NPR', '2026-11-09', '2026-12-09') RETURNING id`,
    [scope.tenantId, scope.organizationId, quotationId],
  );
  const salesOrderId = await exec(
    pool,
    scope,
    `INSERT INTO app.sales_orders
       (tenant_id, organization_id, customer_party_id, quotation_id, quotation_version_id, currency, subtotal,
        discount_amount, taxable_amount, tax_amount, total, fx_rate, amount_npr, credit_days)
     VALUES ($1, $2, $3, $4, $5, 'NPR', 10, 0, 10, 0, 10, 1, 10, 30) RETURNING id`,
    [scope.tenantId, scope.organizationId, partyId, quotationId, versionId],
  );
  const salesOrderLineId = await exec(
    pool,
    scope,
    `INSERT INTO app.sales_order_lines
       (tenant_id, organization_id, sales_order_id, line_no, description, uom, quantity, unit_price, tax_code_id,
        gross, taxable)
     VALUES ($1, $2, $3, 1, 'Router', 'pcs', 10, 1, $4, 10, 10) RETURNING id`,
    [scope.tenantId, scope.organizationId, salesOrderId, tax],
  );
  const warehouseId = await exec(
    pool,
    scope,
    `INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
     VALUES ($1, $2, $3, 'WH', true) RETURNING id`,
    [scope.tenantId, scope.organizationId, `WH-${randomUUID().slice(0, 8)}`],
  );
  const deliveryOrderId = await exec(
    pool,
    scope,
    `INSERT INTO app.delivery_orders
       (tenant_id, organization_id, sales_order_id, customer_party_id, warehouse_id, ship_to, created_by)
     VALUES ($1, $2, $3, $4, $5, '{"line":"Durbar Marg 1","city":"Kathmandu","country":"NP"}'::jsonb, $6)
     RETURNING id`,
    [scope.tenantId, scope.organizationId, salesOrderId, partyId, warehouseId, world.userId],
  );
  return exec(
    pool,
    scope,
    `INSERT INTO app.delivery_order_lines
       (tenant_id, organization_id, delivery_order_id, sales_order_id, line_no, sales_order_line_id, item_id, quantity)
     VALUES ($1, $2, $3, $4, 1, $5, $6, 2) RETURNING id`,
    [scope.tenantId, scope.organizationId, deliveryOrderId, salesOrderId, salesOrderLineId, itemId],
  );
}

/** The serial row and its history, as bytes and values, before and after the migration. */
async function snapshot(pool: Pool, world: World) {
  const one = async (sql: string) =>
    (
      await pool.query<{ xmin: string; row: Record<string, unknown> }>(sql, [
        world.danglingSerialId,
      ])
    ).rows[0];
  return {
    serial: await one(
      `SELECT xmin::text, to_jsonb(s) AS row FROM app.stock_serials s WHERE id = $1`,
    ),
    history: await one(
      `SELECT xmin::text, to_jsonb(e) AS row FROM app.stock_serial_events e WHERE serial_id = $1`,
    ),
  };
}

function validated(pool: Pool): Promise<boolean | undefined> {
  return pool
    .query<{ validated: boolean }>(
      `SELECT c.convalidated AS validated
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'app' AND t.relname = 'stock_serials' AND c.conname = $1`,
      [KEY],
    )
    .then((r) => r.rows[0]?.validated);
}

const REFUSED = { code: '23503', constraint: KEY };

const linkOf = async (world: World, serialId: string) => {
  await exec(
    world.pool,
    world.scope,
    `UPDATE app.stock_serials SET delivery_order_line_id = $2 WHERE id = $1`,
    [serialId, world.lineId],
  );
  const { rows } = await world.pool.query<{ link: string | null }>(
    `SELECT delivery_order_line_id AS link FROM app.stock_serials WHERE id = $1`,
    [serialId],
  );
  return rows[0]?.link;
};

let upgradedDb: TestDatabase;
let freshDb: TestDatabase;
let upgraded: World;
let fresh: World;
let before: Awaited<ReturnType<typeof snapshot>>;
const folders: string[] = [];

beforeAll(async () => {
  upgradedDb = await createTestDatabase({ migrated: false });
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as { entries: JournalEntry[] };
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);
  const folderOf = async (name: string, end: number): Promise<string> => {
    const folder = await mkdtemp(join(tmpdir(), `bos-${name}-`));
    folders.push(folder);
    await mkdir(join(folder, 'meta'));
    const entries = journal.entries.slice(0, end);
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }));
    for (const entry of entries) {
      await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
    }
    return folder;
  };
  await runMigrations(upgradedDb.ownerUrl, await folderOf('before-delivery-orders', index));
  const upgradedPool = new Pool({ connectionString: upgradedDb.ownerUrl, options: POOL_OPTIONS });
  const base = await newWorld(upgradedPool);
  upgraded = { ...base, lineId: '' };
  before = await snapshot(upgradedPool, upgraded);
  await runMigrations(upgradedDb.ownerUrl, await folderOf('through-delivery-orders', index + 1));
  upgraded.lineId = await insertDeliveryLine(upgraded);

  freshDb = await createTestDatabase();
  const freshPool = new Pool({ connectionString: freshDb.ownerUrl, options: POOL_OPTIONS });
  fresh = { ...(await newWorld(freshPool, { legacyLink: false })), lineId: '' };
  fresh.lineId = await insertDeliveryLine(fresh);
}, 240000);

afterAll(async () => {
  await upgraded?.pool.end();
  await fresh?.pool.end();
  await upgradedDb?.drop();
  await freshDb?.drop();
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
});

it('upgraded: keeps the legacy serial link and its history, and leaves the key NOT VALID', async () => {
  expect(await snapshot(upgraded.pool, upgraded)).toEqual(before);
  const { rows } = await upgraded.pool.query<{ link: string }>(
    `SELECT delivery_order_line_id AS link FROM app.stock_serials WHERE id = $1`,
    [upgraded.danglingSerialId],
  );
  expect(rows[0]?.link).toBe(upgraded.danglingLink);
  expect(await validated(upgraded.pool)).toBe(false);
});

it('fresh: a clean install validates the key', async () => {
  expect(await validated(fresh.pool)).toBe(true);
});

describe.each([
  ['upgraded NOT VALID', () => upgraded],
  ['fresh validated', () => fresh],
])('%s', (_name, worldOf) => {
  it('refuses a new link to a delivery order line that does not exist', async () => {
    const w = worldOf();
    await expect(
      exec(
        w.pool,
        w.scope,
        `UPDATE app.stock_serials SET delivery_order_line_id = $2 WHERE id = $1`,
        [w.danglingSerialId, randomUUID()],
      ),
    ).rejects.toMatchObject(REFUSED);
  });

  it("refuses a link to another entity's line", async () => {
    const w = worldOf();
    await expect(
      exec(
        w.pool,
        w.scope,
        `UPDATE app.stock_serials SET delivery_order_line_id = $2 WHERE id = $1`,
        [w.otherEntitySerialId, w.lineId],
      ),
    ).rejects.toMatchObject(REFUSED);
  });

  it("accepts a line of the serial's own entity", async () => {
    const w = worldOf();
    await expect(linkOf(w, w.danglingSerialId)).resolves.toBe(w.lineId);
  });
});
