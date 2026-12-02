import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getTableConfig } from 'drizzle-orm/pg-core';
import * as references from './schema/sales-reference.js';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createParty, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';
const TAG = '0229_sales_units_hs_codes';
interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

let testDb: TestDatabase;
let app: Pool;
const folders: string[] = [];
interface Scope {
  tenantId: string;
  organizationId: string;
}

/** Runs fn in one transaction as bos_app, with `organizationId` as the acting entity (like withTx). */
async function inTx<T>(organizationId: string, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await app.connect();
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
async function exec(scope: Scope, sql: string, params: unknown[] = []): Promise<string> {
  return inTx(scope.organizationId, async (c) => {
    const { rows } = await c.query<{ id?: string }>(sql, params);
    return rows[0]?.id ?? '';
  });
}

async function newScope(): Promise<Scope> {
  const { tenantId, organizationId } = await createTenantWithEntity(app);
  return { tenantId, organizationId };
}

/** A customer party and its customer row (tenant-level). */
async function insertCustomer(scope: Scope): Promise<string> {
  const { partyId } = await createParty(app, { tenantId: scope.tenantId, kind: 'customer' });
  await exec(
    scope,
    `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, address_line, address_city)
     VALUES ($1, $2, $3, 'Acme Pvt. Ltd.', 'acme', 'Durbar Marg 1', 'Kathmandu')`,
    [partyId, scope.tenantId, `CUS-${partyId.slice(0, 8)}`],
  );
  return partyId;
}

interface Quote {
  customerPartyId: string;
  quotationId: string;
  versionId: string;
}

/** A quotation of `scope`'s entity with one Draft version (enough for the SO's version FK). */
async function insertQuote(scope: Scope): Promise<Quote> {
  const customerPartyId = await insertCustomer(scope);
  const opportunityId = await exec(
    scope,
    `INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id)
     VALUES ($1, $2, $3, 'Acme website', $4) RETURNING id`,
    [scope.tenantId, scope.organizationId, `DEAL-${randomUUID().slice(0, 8)}`, customerPartyId],
  );
  const quotationId = await exec(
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
    scope,
    `INSERT INTO app.quotation_versions
       (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until)
     VALUES ($1, $2, $3, 1, 'NPR', '2026-11-09', '2026-12-09') RETURNING id`,
    [scope.tenantId, scope.organizationId, quotationId],
  );
  return { customerPartyId, quotationId, versionId };
}

let nextSeq = 1;

/** Issues a draft as the issue command would: number, BS date, NPR snapshot, snapshots and hash in one UPDATE. */
async function issue(scope: Scope, invoiceId: string): Promise<void> {
  const seq = nextSeq++;
  await exec(
    scope,
    `UPDATE app.invoices
        SET status = 'issued', number = $2, seq = $3, fiscal_year = '2083/84', issue_date = '2026-11-09',
            issue_date_bs = '2083-07-23', due_date = '2026-12-09', fx_rate = 1, amount_npr = total,
            seller_snapshot = '{"name": "Techrida Pvt. Ltd.", "pan": "600000001"}',
            buyer_snapshot = '{"name": "Acme Pvt. Ltd."}', content_hash = decode(repeat('ab', 32), 'hex'),
            issued_at = now()
      WHERE id = $1`,
    [invoiceId, `INV-2083/84-${String(seq).padStart(5, '0')}`, seq],
  );
}

function insertTaxCode(scope: Scope): Promise<string> {
  return exec(
    scope,
    `INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
     VALUES ($1, $2, 'VAT 13%', 'vat', 1300, true, '2026-01-01') RETURNING id`,
    [scope.tenantId, `VAT13-${randomUUID().slice(0, 8)}`],
  );
}
const tables = [
  ['quotation_lines', 'version_id'],
  ['sales_order_lines', 'sales_order_id'],
  ['invoice_lines', 'invoice_id'],
] as const;
let scope: Scope;
let other: Scope;
const orglessId = randomUUID();
let quote: Quote;
let order: string;
let invoice: string;
const units = ['pcs', 'Pcs', 'lot', 'visit', '', 'x'.repeat(25)];
async function snapshot() {
  return Promise.all(
    tables.map(
      async ([table]) =>
        (
          await app.query<{ xmin: string; row: Record<string, unknown> }>(
            `SELECT xmin::text, to_jsonb(l) - ARRAY['supply_kind','hs_code','hs_description'] AS row FROM app.${table} l ORDER BY id`,
          )
        ).rows,
    ),
  );
}
let before: Awaited<ReturnType<typeof snapshot>>;
beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
  app = new Pool({
    connectionString: testDb.ownerUrl,
    options:
      '-c bos.actor_kind=system -c bos.actor_id=classification-test -c bos.correlation_id=test',
  });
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
  await runMigrations(testDb.ownerUrl, await folderOf('before-classification', index));

  await app.query('INSERT INTO app.tenants (id) VALUES ($1)', [orglessId]);
  scope = await newScope();
  other = await newScope();
  quote = await insertQuote(scope);
  const ids = [scope.tenantId, scope.organizationId, quote.customerPartyId];
  order = await exec(
    scope,
    `INSERT INTO app.sales_orders(tenant_id,organization_id,customer_party_id,quotation_id,quotation_version_id,currency,subtotal,discount_amount,taxable_amount,tax_amount,total,fx_rate,amount_npr,credit_days) VALUES($1,$2,$3,$4,$5,'NPR',1,0,1,0,1,1,1,30) RETURNING id`,
    [...ids, quote.quotationId, quote.versionId],
  );
  invoice = await exec(
    scope,
    `INSERT INTO app.invoices(tenant_id,organization_id,customer_party_id,kind,manual_reason,currency,subtotal,discount_amount,taxable_vat_amount,tax_amount,total) VALUES($1,$2,$3,'tax_invoice','Legacy','NPR',1,0,1,0,1) RETURNING id`,
    ids,
  );
  const tax = await insertTaxCode(scope);
  for (const [i, [table, parent]] of tables.entries()) {
    for (const [j, uom] of [
      ...units.slice(i * 2, i * 2 + 2),
      ['ream', 'drum', 'coil'][i],
    ].entries()) {
      await exec(
        scope,
        `INSERT INTO app.${table}(tenant_id,organization_id,${parent},line_no,description,uom,quantity,unit_price,tax_code_id,gross,taxable) VALUES($1,$2,$3,$4,'Legacy',$5,1,1,$6,1,1)`,
        [...ids.slice(0, 2), [quote.versionId, order, invoice][i], j + 1, uom, tax],
      );
    }
  }
  await issue(scope, invoice);
  before = await snapshot();
  await runMigrations(testDb.ownerUrl, await folderOf('through-classification', index + 3));
}, 240000);
afterAll(async () => {
  await app?.end();
  await testDb?.drop();
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
});
it('backfills exact units by tenant without rewriting legacy snapshots', async () => {
  expect(await snapshot()).toEqual(before);
  expect(
    (
      await app.query<{ code: string }>('SELECT code FROM app.sales_units WHERE tenant_id=$1', [
        orglessId,
      ])
    ).rows,
  ).toEqual([]);
  const seeds = 'pcs nos set box lot hour day week month year job visit kg m ltr'.split(' ');
  for (const org of [scope, other]) {
    const rows = (
      await app.query<{ code: string }>('SELECT code FROM app.sales_units WHERE tenant_id=$1', [
        org.tenantId,
      ])
    ).rows;
    expect(rows.map((row) => row.code).sort()).toEqual(
      (org === scope ? [...seeds, 'ream', 'drum', 'coil'] : [...seeds]).sort(),
    );
  }
  const audits = async () =>
    Number(
      (
        await app.query<{ count: string }>(
          "SELECT count(*) FROM audit.audit_events WHERE actor_id='system:migration-0229'",
        )
      ).rows[0]?.count,
    );
  expect(await audits()).toBe(33);
  const sql = await readFile(join(MIGRATIONS_FOLDER, TAG + '.sql'), 'utf8');
  await inTx(scope.organizationId, async (c) => {
    await c.query(sql);
  });
  expect(await audits()).toBe(33);
});
it('preserves document types and reference identities and enforces the HS tuple', async () => {
  const reject = async (sql: string, params: unknown[] = []) =>
    expect(exec(scope, sql, params)).rejects.toMatchObject({ code: '23514' });
  const classify = (id: string) =>
    exec(scope, "UPDATE app.quotations SET supply_type='goods' WHERE id=$1", [id]);
  await expect(classify(quote.quotationId)).rejects.toThrow('supply_type_mismatch');
  const frozen = await insertQuote(scope);
  await exec(
    scope,
    `UPDATE app.quotation_versions SET status='cancelled', cancel_reason='Duplicate',
    cancelled_at=now() WHERE id=$1`,
    [frozen.versionId],
  );
  await expect(classify(frozen.quotationId)).rejects.toThrow('supply_type_mismatch');
  const editable = await insertQuote(scope);
  await exec(scope, "UPDATE app.quotations SET supply_type='goods' WHERE id=$1", [
    editable.quotationId,
  ]);
  await expect(
    exec(scope, 'UPDATE app.sales_orders SET quotation_id=$1 WHERE id=$2', [
      editable.quotationId,
      order,
    ]),
  ).rejects.toMatchObject({ constraint: 'supply_type_match' });
  const draftInvoice = await exec(
    scope,
    `INSERT INTO app.invoices(tenant_id,organization_id,customer_party_id,kind,manual_reason,currency,supply_type)
     VALUES($1,$2,$3,'tax_invoice','Classification test','NPR','goods') RETURNING id`,
    [scope.tenantId, scope.organizationId, quote.customerPartyId],
  );
  for (const [column, parent] of [
    ['sales_order_id', order],
    ['original_invoice_id', invoice],
  ]) {
    await expect(
      exec(scope, `UPDATE app.invoices SET ${column}=$1 WHERE id=$2`, [parent, draftInvoice]),
    ).rejects.toMatchObject({ constraint: 'supply_type_match' });
  }
  for (const value of ['service', null])
    await reject('UPDATE app.quotations SET supply_type=$2 WHERE id=$1', [
      editable.quotationId,
      value,
    ]);
  await reject(
    "INSERT INTO app.sales_orders(tenant_id, quotation_id, supply_type) VALUES($1,$2,'service')",
    [scope.tenantId, quote.quotationId],
  );
  await reject(
    "INSERT INTO app.invoices(tenant_id,sales_order_id,supply_type) VALUES($1,$2,'goods')",
    [scope.tenantId, order],
  );
  await reject(
    "INSERT INTO app.invoices(tenant_id,original_invoice_id,supply_type) VALUES($1,$2,'goods')",
    [scope.tenantId, invoice],
  );
  for (const [table, id] of [
    ['sales_orders', order],
    ['invoices', invoice],
  ])
    await reject(`UPDATE app.${table} SET supply_type='goods' WHERE id=$1`, [id]);
  await exec(
    scope,
    "INSERT INTO app.hs_codes(tenant_id,code,description) VALUES($1,'8471','Computers')",
    [scope.tenantId],
  );
  for (const table of ['sales_units', 'hs_codes']) {
    const code = table === 'hs_codes' ? '8471' : 'pcs';
    await exec(scope, `UPDATE app.${table} SET code='1234' WHERE tenant_id=$1 AND code=$2`, [
      scope.tenantId,
      code,
    ]);
    await exec(scope, `DELETE FROM app.${table} WHERE tenant_id=$1 AND code='1234'`, [
      scope.tenantId,
    ]);
  }
  await exec(
    scope,
    "UPDATE app.quotation_lines SET supply_kind='goods',hs_code='8471',hs_description=NULL",
  );
  for (const [kind, code, description] of [
    ['goods', null, 'Computer'],
    ['service', '8471', 'Computer'],
    [null, '8471', 'Computer'],
  ]) {
    await reject('UPDATE app.quotation_lines SET supply_kind=$1,hs_code=$2,hs_description=$3', [
      kind,
      code,
      description,
    ]);
  }
});

it.each(Object.values(references).map((table) => getTableConfig(table)))(
  'matches the migrated columns, constraints and indexes for $name',
  async (config) => {
    const relation = [`app.${config.name}`];
    const names = async (query: string) =>
      (await app.query<{ name: string }>(query, relation)).rows.map((row) => row.name).sort();
    expect(
      await names(
        'SELECT attname AS name FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped',
      ),
    ).toEqual(config.columns.map((column) => column.name).sort());
    expect(
      await names('SELECT conname AS name FROM pg_constraint WHERE conrelid=$1::regclass'),
    ).toEqual(
      [
        `${config.name}_pkey`,
        ...config.foreignKeys.map((key) => key.getName()),
        ...config.uniqueConstraints.map((key) => key.getName()),
        ...config.checks.map((check) => check.name),
      ].sort(),
    );
    expect(
      await names(
        'SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE i.indrelid=$1::regclass AND NOT EXISTS (SELECT FROM pg_constraint k WHERE k.conindid=i.indexrelid)',
      ),
    ).toEqual(config.indexes.map((index) => index.config.name).sort());
  },
);
