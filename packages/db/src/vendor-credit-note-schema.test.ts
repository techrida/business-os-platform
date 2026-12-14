// Database behaviour tests for migrations 0565 and 0566 (P7 unit F15, test D3) on a real Postgres
// (Testcontainers, needs Docker). Run with: pnpm --filter @bos/db exec vitest run src/vendor-credit-note-schema.test.ts
import { randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createParty, createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  userId: string;
}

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

async function insertReturningId(
  organizationId: string,
  sql: string,
  values: unknown[],
): Promise<string> {
  const { rows } = await inTx(organizationId, (c) => c.query<{ id: string }>(sql, values));
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('insert returned no row');
  return id;
}

let panSeq = 0;

async function setupScope(): Promise<{ scope: Scope; vendorA: string; vendorB: string }> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(app);
  const { userId } = await createStaffUser(app, { tenantId, organizationId, idpOrgId });
  const scope = { tenantId, organizationId, userId };
  const makeVendor = async () => {
    const { partyId } = await createParty(app, { tenantId, kind: 'vendor' });
    panSeq += 1;
    await inTx(organizationId, async (c) => {
      await c.query(
        `INSERT INTO app.vendors (id, tenant_id, legal_name, kind, pan, country, created_by)
         VALUES ($1, $2, $3, 'company', $4, 'NP', $5)`,
        [partyId, tenantId, `Vendor ${panSeq}`, String(500_000_000 + panSeq), userId],
      );
      await c.query(
        `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency)
         VALUES ($1, $2, $3, 'NPR')`,
        [tenantId, organizationId, partyId],
      );
    });
    return partyId;
  };
  return { scope, vendorA: await makeVendor(), vendorB: await makeVendor() };
}

function insertDocument(scope: Scope): Promise<string> {
  return insertReturningId(
    scope.organizationId,
    `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
     VALUES ($1, $2, 'test_memo', $3) RETURNING id`,
    [scope.tenantId, scope.organizationId, randomUUID()],
  );
}

async function insertBillRow(
  scope: Scope,
  vendorId: string,
  kind: 'bill' | 'vendor_credit_note',
  creditsBillId: string | null,
): Promise<string> {
  const documentId = await insertDocument(scope);
  return insertReturningId(
    scope.organizationId,
    `INSERT INTO app.vendor_bills
       (tenant_id, organization_id, kind, vendor_id, vendor_invoice_no, invoice_date, fiscal_year, currency,
        document_id, status, net_total, vat_total, tds_total, payable_total, fx_rate, payable_total_npr,
        credits_bill_id, entered_by)
     VALUES ($1, $2, $3, $4, $5, '2026-11-09', '2083/84', 'NPR', $6, 'draft', 100.00, 13.00, 0.00, 113.00,
             1, 113.00, $7, $8)
     RETURNING id`,
    [
      scope.tenantId,
      scope.organizationId,
      kind,
      vendorId,
      `INV-${randomUUID()}`,
      documentId,
      creditsBillId,
      scope.userId,
    ],
  );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:vendor-credit-note-schema-test'],
    ['bos.correlation_id', 'vendor-credit-note-schema-test'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    await bosAdmin.query(
      `ALTER ROLE bos_app_bypass IN DATABASE ${testDb.name} SET ${key} = '${value}'`,
    );
  }
  await bosAdmin.end();
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await testDb?.drop();
});

describe('0565 and 0566 database rules', () => {
  it('the database keeps the credit note link and the payable side', async () => {
    const { scope, vendorA, vendorB } = await setupScope();
    const billA = await insertBillRow(scope, vendorA, 'bill', null);
    const billB = await insertBillRow(scope, vendorB, 'bill', null);

    await expect(insertBillRow(scope, vendorA, 'vendor_credit_note', null)).rejects.toMatchObject({
      code: '23514',
      constraint: 'vendor_bills_credits_bill_check',
    });

    await expect(insertBillRow(scope, vendorA, 'bill', billA)).rejects.toMatchObject({
      code: '23514',
      constraint: 'vendor_bills_credits_bill_check',
    });

    await expect(insertBillRow(scope, vendorA, 'vendor_credit_note', billB)).rejects.toMatchObject({
      code: '23503',
      constraint: 'vendor_bills_credits_bill_fk',
    });

    const noteId = await insertBillRow(scope, vendorA, 'vendor_credit_note', billA);
    expect(noteId).toBeTruthy();

    await expect(
      insertReturningId(
        scope.organizationId,
        `INSERT INTO app.open_items
           (tenant_id, organization_id, side, direction, customer_party_id, vendor_party_id, source_type,
            source_id, currency, amount, amount_npr, fx_rate, document_date)
         VALUES ($1, $2, 'receivable', 'debit', $3, NULL, 'vendor_credit_note', $4, 'NPR', 113.00, 113.00,
                 1, '2026-11-09')
         RETURNING id`,
        [
          scope.tenantId,
          scope.organizationId,
          (await createParty(app, { tenantId: scope.tenantId, kind: 'customer' })).partyId,
          randomUUID(),
        ],
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'open_items_source_side_check',
    });

    const openItemId = await insertReturningId(
      scope.organizationId,
      `INSERT INTO app.open_items
         (tenant_id, organization_id, side, direction, customer_party_id, vendor_party_id, source_type,
          source_id, currency, amount, amount_npr, fx_rate, document_date)
       VALUES ($1, $2, 'payable', 'debit', NULL, $3, 'vendor_credit_note', $4, 'NPR', 113.00, 113.00,
               1, '2026-11-09')
       RETURNING id`,
      [scope.tenantId, scope.organizationId, vendorA, noteId],
    );
    expect(openItemId).toBeTruthy();
  });
});
