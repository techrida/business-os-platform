// Integration test for migration 0233_untyped_draft_quotations_mixed (PROD-U25): a quotation drafted before supply
// types whose type can still be set (every version draft or returned, no sales order) becomes 'mixed' in every
// entity; a quotation past that point, a typed one, its sales order and every invoice keep their rows untouched;
// a second run changes nothing.
// Needs Docker. Run with: pnpm --filter @bos/db exec vitest run src/untyped-draft-quotations-migration.test.ts
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createParty, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0233_untyped_draft_quotations_mixed';
interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}
interface Scope {
  tenantId: string;
  organizationId: string;
}
interface Quote {
  customerPartyId: string;
  quotationId: string;
  versionId: string;
}

let testDb: TestDatabase;
let app: Pool;
const folders: string[] = [];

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

/** A quotation with one draft version, typed `supplyType` (NULL: drafted before supply types). */
async function insertQuote(scope: Scope, supplyType: string | null = null): Promise<Quote> {
  const { partyId: customerPartyId } = await createParty(app, {
    tenantId: scope.tenantId,
    kind: 'customer',
  });
  await exec(
    scope,
    `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, address_line, address_city)
     VALUES ($1, $2, $3, 'Acme Pvt. Ltd.', 'acme', 'Durbar Marg 1', 'Kathmandu')`,
    [customerPartyId, scope.tenantId, `CUS-${customerPartyId.slice(0, 8)}`],
  );
  const opportunityId = await exec(
    scope,
    `INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id)
     VALUES ($1, $2, $3, 'Acme website', $4) RETURNING id`,
    [scope.tenantId, scope.organizationId, `DEAL-${randomUUID().slice(0, 8)}`, customerPartyId],
  );
  const quotationId = await exec(
    scope,
    `INSERT INTO app.quotations
       (tenant_id, organization_id, number, customer_party_id, opportunity_id, supply_type)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [
      scope.tenantId,
      scope.organizationId,
      `QT-${randomUUID().slice(0, 8)}`,
      customerPartyId,
      opportunityId,
      supplyType,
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

let scope: Scope;
let other: Scope;
const q = {} as Record<'open' | 'otherEntity' | 'cancelled' | 'ordered' | 'typed', Quote>;
let order = '';
let invoice = '';
let migrationSql = '';

/** xmin and supply type of each row the migration must leave alone. */
async function untouched() {
  const { rows } = await app.query<{
    kind: string;
    id: string;
    xmin: string;
    supply_type: string | null;
  }>(
    `SELECT 'quotation' AS kind, id, xmin::text AS xmin, supply_type FROM app.quotations WHERE id = ANY($1)
     UNION ALL SELECT 'order', id, xmin::text, supply_type FROM app.sales_orders WHERE id = $2
     UNION ALL SELECT 'invoice', id, xmin::text, supply_type FROM app.invoices WHERE id = $3
     ORDER BY 1, 2`,
    [[q.cancelled.quotationId, q.ordered.quotationId, q.typed.quotationId], order, invoice],
  );
  return rows;
}

const supplyTypeOf = async (id: string) =>
  (
    await app.query<{ s: string | null }>(
      'SELECT supply_type AS s FROM app.quotations WHERE id = $1',
      [id],
    )
  ).rows[0]?.s;

let before: Awaited<ReturnType<typeof untouched>>;

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
  app = new Pool({
    connectionString: testDb.ownerUrl,
    options: '-c bos.actor_kind=system -c bos.actor_id=untyped-test -c bos.correlation_id=test',
  });
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as { entries: JournalEntry[] };
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);
  migrationSql = await readFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8');
  const folderOf = async (name: string, entries: JournalEntry[]): Promise<string> => {
    const folder = await mkdtemp(join(tmpdir(), `bos-${name}-`));
    folders.push(folder);
    await mkdir(join(folder, 'meta'));
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }));
    for (const entry of entries) {
      await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
    }
    return folder;
  };
  await runMigrations(
    testDb.ownerUrl,
    await folderOf('before-0233', journal.entries.slice(0, index)),
  );

  scope = await newScope();
  other = await newScope();
  q.open = await insertQuote(scope);
  q.otherEntity = await insertQuote(other);
  q.cancelled = await insertQuote(scope);
  await exec(
    scope,
    `UPDATE app.quotation_versions SET status = 'cancelled', cancel_reason = 'Lost', cancelled_at = now(),
            version = version + 1 WHERE id = $1`,
    [q.cancelled.versionId],
  );
  q.ordered = await insertQuote(scope);
  order = await exec(
    scope,
    `INSERT INTO app.sales_orders (tenant_id, organization_id, customer_party_id, quotation_id,
       quotation_version_id, currency, subtotal, discount_amount, taxable_amount, tax_amount, total, fx_rate,
       amount_npr, credit_days)
     VALUES ($1, $2, $3, $4, $5, 'NPR', 1, 0, 1, 0, 1, 1, 1, 30) RETURNING id`,
    [
      scope.tenantId,
      scope.organizationId,
      q.ordered.customerPartyId,
      q.ordered.quotationId,
      q.ordered.versionId,
    ],
  );
  q.typed = await insertQuote(scope, 'service');
  invoice = await exec(
    scope,
    `INSERT INTO app.invoices (tenant_id, organization_id, customer_party_id, kind, manual_reason, currency,
       subtotal, discount_amount, taxable_vat_amount, tax_amount, total)
     VALUES ($1, $2, $3, 'tax_invoice', 'Legacy', 'NPR', 1, 0, 1, 0, 1) RETURNING id`,
    [scope.tenantId, scope.organizationId, q.open.customerPartyId],
  );
  before = await untouched();

  await runMigrations(
    testDb.ownerUrl,
    await folderOf('through-0233', journal.entries.slice(0, index + 1)),
  );
}, 240000);

afterAll(async () => {
  await app?.end();
  await testDb?.drop();
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
});

it('types every untyped quotation that can still be typed as mixed, in every entity', async () => {
  expect(await supplyTypeOf(q.open.quotationId)).toBe('mixed');
  expect(await supplyTypeOf(q.otherEntity.quotationId)).toBe('mixed');
});

it('leaves frozen and typed quotations, sales orders and invoices untouched', async () => {
  expect(await untouched()).toEqual(before);
  expect(await supplyTypeOf(q.cancelled.quotationId)).toBeNull();
  expect(await supplyTypeOf(q.ordered.quotationId)).toBeNull();
  expect(await supplyTypeOf(q.typed.quotationId)).toBe('service');
  expect(before.filter((row) => row.kind !== 'quotation').map((row) => row.supply_type)).toEqual([
    null,
    null,
  ]);
});

it('changes nothing when run again', async () => {
  const all = async () =>
    (
      await app.query<{ id: string; xmin: string }>(
        'SELECT id, xmin::text AS xmin FROM app.quotations ORDER BY id',
      )
    ).rows;
  const first = await all();
  const c = await app.connect();
  try {
    await c.query('BEGIN');
    for (const statement of migrationSql.split('--> statement-breakpoint'))
      await c.query(statement);
    await c.query('COMMIT');
  } finally {
    c.release();
  }
  expect(await all()).toEqual(first);
});
