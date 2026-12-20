// 0910 and 0911 (P7 C27): the catalogue item on order and invoice lines, and the freeze of a sales order's lines once
// it leaves draft. Proven twice (plan section 5e): on a database upgraded step by step (migrated to just before 0910,
// S20's catalogue tables present, rows written, then 0910 and 0911 applied) and on a fresh install.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createParty, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0910_order_invoice_lines_catalog_item';
interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}
interface Scope {
  tenantId: string;
  organizationId: string;
}
const POOL_OPTIONS =
  '-c bos.actor_kind=system -c bos.actor_id=freeze-test -c bos.correlation_id=test';

/** One database with the rows the tests read. */
interface World {
  pool: Pool;
  scope: Scope;
  other: Scope;
  tax: string;
  draftOrder: string;
  confirmedOrder: string;
  invoice: string;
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

async function newScope(pool: Pool): Promise<Scope> {
  const { tenantId, organizationId } = await createTenantWithEntity(pool);
  return { tenantId, organizationId };
}

/** A customer party and its customer row (tenant-level). */
async function insertCustomer(pool: Pool, scope: Scope): Promise<string> {
  const { partyId } = await createParty(pool, { tenantId: scope.tenantId, kind: 'customer' });
  const { rowCount } = await pool.query(
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'app' AND table_name = 'customers' AND column_name = 'number'`,
  );
  if (rowCount === 0) {
    await exec(pool, scope, 'INSERT INTO app.customers (id, tenant_id) VALUES ($1, $2)', [
      partyId,
      scope.tenantId,
    ]);
  } else {
    await exec(
      pool,
      scope,
      `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, address_line, address_city)
       VALUES ($1, $2, $3, 'Acme Pvt. Ltd.', 'acme', 'Durbar Marg 1', 'Kathmandu')`,
      [partyId, scope.tenantId, `CUS-${partyId.slice(0, 8)}`],
    );
  }
  return partyId;
}

interface Quote {
  customerPartyId: string;
  quotationId: string;
  versionId: string;
}

/** A quotation of `scope`'s entity with one Draft version (enough for the order's version FK). */
async function insertQuote(pool: Pool, scope: Scope): Promise<Quote> {
  const customerPartyId = await insertCustomer(pool, scope);
  const opportunityId = await exec(
    pool,
    scope,
    `INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id)
     VALUES ($1, $2, $3, 'Acme website', $4) RETURNING id`,
    [scope.tenantId, scope.organizationId, `DEAL-${randomUUID().slice(0, 8)}`, customerPartyId],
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
      customerPartyId,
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
  return { customerPartyId, quotationId, versionId };
}

function insertTaxCode(pool: Pool, scope: Scope): Promise<string> {
  return exec(
    pool,
    scope,
    `INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
     VALUES ($1, $2, 'VAT 13%', 'vat', 1300, true, '2026-01-01') RETURNING id`,
    [scope.tenantId, `VAT13-${randomUUID().slice(0, 8)}`],
  );
}

/** A draft order of its own quotation, with no lines. */
async function insertOrder(pool: Pool, scope: Scope): Promise<string> {
  const quote = await insertQuote(pool, scope);
  return exec(
    pool,
    scope,
    `INSERT INTO app.sales_orders(tenant_id,organization_id,customer_party_id,quotation_id,quotation_version_id,currency,subtotal,discount_amount,taxable_amount,tax_amount,total,fx_rate,amount_npr,credit_days)
     VALUES($1,$2,$3,$4,$5,'NPR',1,0,1,0,1,1,1,30) RETURNING id`,
    [
      scope.tenantId,
      scope.organizationId,
      quote.customerPartyId,
      quote.quotationId,
      quote.versionId,
    ],
  );
}

/** INSERT of one line of `orderId`; the statement the freeze refuses on a confirmed order. */
const orderLine = (world: World, orderId: string, lineNo: number) =>
  exec(
    world.pool,
    world.scope,
    `INSERT INTO app.sales_order_lines(tenant_id,organization_id,sales_order_id,line_no,description,uom,quantity,unit_price,tax_code_id,gross,taxable)
     VALUES($1,$2,$3,$4,'Legacy','pcs',1,1,$5,1,1) RETURNING id`,
    [world.scope.tenantId, world.scope.organizationId, orderId, lineNo, world.tax],
  );

/** The rows every test reads: a quotation line, a draft and a confirmed order with one line each, a draft invoice. */
async function writeRows(pool: Pool): Promise<World> {
  const scope = await newScope(pool);
  const other = await newScope(pool);
  const tax = await insertTaxCode(pool, scope);
  const world: World = { pool, scope, other, tax, draftOrder: '', confirmedOrder: '', invoice: '' };
  const quote = await insertQuote(pool, scope);
  await exec(
    pool,
    scope,
    `INSERT INTO app.quotation_lines(tenant_id,organization_id,version_id,line_no,description,uom,quantity,unit_price,tax_code_id,gross,taxable)
     VALUES($1,$2,$3,1,'Legacy','pcs',1,1,$4,1,1)`,
    [scope.tenantId, scope.organizationId, quote.versionId, tax],
  );
  world.draftOrder = await insertOrder(pool, scope);
  await orderLine(world, world.draftOrder, 1);
  world.confirmedOrder = await insertOrder(pool, scope);
  await orderLine(world, world.confirmedOrder, 1);
  await exec(
    pool,
    scope,
    `UPDATE app.sales_orders SET status = 'confirmed', number = 'SO-2083/84-00001', seq = 1, fiscal_year = '2083/84', confirmed_at = now() WHERE id = $1`,
    [world.confirmedOrder],
  );
  world.invoice = await exec(
    pool,
    scope,
    `INSERT INTO app.invoices(tenant_id,organization_id,customer_party_id,kind,manual_reason,currency,subtotal,discount_amount,taxable_vat_amount,tax_amount,total)
     VALUES($1,$2,$3,'tax_invoice','Legacy','NPR',1,0,1,0,1) RETURNING id`,
    [scope.tenantId, scope.organizationId, quote.customerPartyId],
  );
  await exec(
    pool,
    scope,
    `INSERT INTO app.invoice_lines(tenant_id,organization_id,invoice_id,line_no,description,uom,quantity,unit_price,tax_code_id,gross,taxable)
     VALUES($1,$2,$3,1,'Legacy','pcs',1,1,$4,1,1)`,
    [scope.tenantId, scope.organizationId, world.invoice, tax],
  );
  return world;
}

/** A catalogue item of `scope`'s tenant (S20's NOT NULL columns), written through the owner pool. */
async function seedItem(pool: Pool, scope: Scope): Promise<string> {
  const code = `U${randomUUID().slice(0, 8)}`;
  const unit = await exec(
    pool,
    scope,
    `INSERT INTO app.sales_units (tenant_id, code) VALUES ($1, $2) RETURNING id`,
    [scope.tenantId, code],
  );
  return exec(
    pool,
    scope,
    `INSERT INTO app.catalog_items (tenant_id, code, name, item_type, unit_id)
     VALUES ($1, $2, 'Router', 'non_stock', $3) RETURNING id`,
    [scope.tenantId, `ITEM-${code}`, unit],
  );
}

const tables = ['quotation_lines', 'sales_order_lines', 'invoice_lines'] as const;
async function snapshot(pool: Pool) {
  return Promise.all(
    tables.map(
      async (table) =>
        (
          await pool.query<{ xmin: string; row: Record<string, unknown> }>(
            `SELECT xmin::text, to_jsonb(l) - ARRAY['catalog_item_id'] AS row FROM app.${table} l ORDER BY id`,
          )
        ).rows,
    ),
  );
}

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
  await runMigrations(upgradedDb.ownerUrl, await folderOf('before-line-freeze', index));
  upgraded = await writeRows(
    new Pool({ connectionString: upgradedDb.ownerUrl, options: POOL_OPTIONS }),
  );
  before = await snapshot(upgraded.pool);
  await runMigrations(upgradedDb.ownerUrl, await folderOf('through-line-freeze', index + 2));

  freshDb = await createTestDatabase();
  fresh = await writeRows(new Pool({ connectionString: freshDb.ownerUrl, options: POOL_OPTIONS }));
}, 240000);

afterAll(async () => {
  await upgraded?.pool.end();
  await fresh?.pool.end();
  await upgradedDb?.drop();
  await freshDb?.drop();
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
});

const FROZEN = { code: '23514', constraint: 'sales_order_lines_frozen_check' };

it('upgraded: keeps every existing line row as it was, with a null item', async () => {
  expect(await snapshot(upgraded.pool)).toEqual(before);
  for (const table of tables) {
    const { rows } = await upgraded.pool.query<{ count: string }>(
      `SELECT count(*) FROM app.${table} WHERE catalog_item_id IS NOT NULL`,
    );
    expect(rows[0]?.count, table).toBe('0');
  }
});

describe.each([
  ['upgraded step by step', () => upgraded],
  ['fresh install', () => fresh],
])('%s', (_name, worldOf) => {
  it('refuses changing, adding or deleting a line of a confirmed order', async () => {
    const w = worldOf();
    await expect(
      exec(
        w.pool,
        w.scope,
        `UPDATE app.sales_order_lines SET description = 'Changed' WHERE sales_order_id = $1`,
        [w.confirmedOrder],
      ),
    ).rejects.toMatchObject(FROZEN);
    await expect(orderLine(w, w.confirmedOrder, 2)).rejects.toMatchObject(FROZEN);
    await expect(
      exec(w.pool, w.scope, `DELETE FROM app.sales_order_lines WHERE sales_order_id = $1`, [
        w.confirmedOrder,
      ]),
    ).rejects.toMatchObject(FROZEN);
  });

  it('lets the amendment add a line inside its own transaction only', async () => {
    const w = worldOf();
    await inTx(w.pool, w.scope.organizationId, async (c) => {
      await c.query(`SELECT set_config('bos.order_amendment', 'on', true)`);
      await c.query(
        `INSERT INTO app.sales_order_lines(tenant_id,organization_id,sales_order_id,line_no,description,uom,quantity,unit_price,tax_code_id,gross,taxable)
         VALUES($1,$2,$3,2,'Amended','pcs',1,1,$4,1,1)`,
        [w.scope.tenantId, w.scope.organizationId, w.confirmedOrder, w.tax],
      );
    });
    const { rows } = await w.pool.query<{ count: string }>(
      `SELECT count(*) FROM app.sales_order_lines WHERE sales_order_id = $1`,
      [w.confirmedOrder],
    );
    expect(rows[0]?.count).toBe('2');
    await expect(orderLine(w, w.confirmedOrder, 3)).rejects.toMatchObject(FROZEN);
  });

  it("lets a draft order's lines change, and a timestamp-only update of a confirmed line", async () => {
    const w = worldOf();
    await exec(
      w.pool,
      w.scope,
      `UPDATE app.sales_order_lines SET description = 'Changed' WHERE sales_order_id = $1`,
      [w.draftOrder],
    );
    const added = await orderLine(w, w.draftOrder, 2);
    await exec(w.pool, w.scope, `DELETE FROM app.sales_order_lines WHERE id = $1`, [added]);
    await exec(
      w.pool,
      w.scope,
      `UPDATE app.sales_order_lines SET updated_at = now() WHERE sales_order_id = $1`,
      [w.confirmedOrder],
    );
  });

  it("keys the item id to the tenant's catalogue", async () => {
    const w = worldOf();
    const item = await seedItem(w.pool, w.scope);
    const setItem = (id: string) =>
      exec(
        w.pool,
        w.scope,
        `UPDATE app.sales_order_lines SET catalog_item_id = $2 WHERE sales_order_id = $1`,
        [w.draftOrder, id],
      );
    await setItem(item);
    const missing = { code: '23503', constraint: 'sales_order_lines_catalog_item_fk' };
    await expect(setItem(randomUUID())).rejects.toMatchObject(missing);
    await expect(setItem(await seedItem(w.pool, w.other))).rejects.toMatchObject(missing);
    await expect(
      exec(
        w.pool,
        w.scope,
        `UPDATE app.invoice_lines SET catalog_item_id = gen_random_uuid() WHERE invoice_id = $1`,
        [w.invoice],
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'invoice_lines_catalog_item_fk' });
  });

  it('a cancelled or completed order is frozen too', async () => {
    const w = worldOf();
    await exec(
      w.pool,
      w.scope,
      `UPDATE app.sales_orders SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'test' WHERE id = $1`,
      [w.confirmedOrder],
    );
    await expect(
      exec(
        w.pool,
        w.scope,
        `UPDATE app.sales_order_lines SET description = 'Changed' WHERE sales_order_id = $1`,
        [w.confirmedOrder],
      ),
    ).rejects.toMatchObject(FROZEN);
  });
});
