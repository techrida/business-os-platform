// The advance payout source kind is admitted by 0555 while unknown kinds remain rejected by the database.
// Run with: pnpm --filter @bos/db exec vitest run src/payout-advance-lines.test.ts
import { randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createCompanyBankAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  recorder: string;
  vendorId: string;
  bankAccountId: string;
  vendorBankAccountId: string;
  requestId: string;
  requestLineId: string;
  openItemId: string;
}

async function inTx<T>(
  scope: Pick<Scope, 'tenantId' | 'organizationId'>,
  fn: (c: PoolClient) => Promise<T>,
) {
  const c = await app.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('bos.tenant_id', $1, true)`, [scope.tenantId]);
    await c.query(`SELECT set_config('bos.organization_id', $1, true)`, [scope.organizationId]);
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

async function run<T extends object>(
  scope: Pick<Scope, 'tenantId' | 'organizationId'>,
  statement: string,
  params: unknown[] = [],
): Promise<T> {
  return inTx(scope, async (c) => {
    const { rows } = await c.query<T>(statement, params);
    return rows[0] as T;
  });
}

function newPan(): string {
  return randomUUID().replaceAll(/\D/g, '').padEnd(9, '7').slice(0, 9);
}

async function newScope(): Promise<Scope> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(app);
  const staff = { tenantId, organizationId, idpOrgId };
  const { userId: recorder } = await createStaffUser(app, staff);
  const { userId: confirmer } = await createStaffUser(app, staff);
  const base = { tenantId, organizationId };
  const { partyId: vendorId } = await createParty(app, { tenantId, kind: 'vendor' });
  await run(
    base,
    `INSERT INTO app.vendors (id, tenant_id, legal_name, kind, pan, country, created_by)
     VALUES ($1, $2, 'Himal Supplies Pvt. Ltd.', 'company', $3, 'NP', $4) RETURNING id`,
    [vendorId, tenantId, newPan(), recorder],
  );
  await run(
    base,
    `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency)
     VALUES ($1, $2, $3, 'NPR') RETURNING vendor_id AS id`,
    [tenantId, organizationId, vendorId],
  );
  const { id: bankAccountId } = await createCompanyBankAccount(app, base);
  const { id: billDocumentId } = await run<{ id: string }>(
    base,
    `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
     VALUES ($1, $2, 'test_memo', $3) RETURNING id`,
    [tenantId, organizationId, randomUUID()],
  );
  const { id: billId } = await run<{ id: string }>(
    base,
    `INSERT INTO app.vendor_bills
       (tenant_id, organization_id, kind, vendor_id, vendor_invoice_no, invoice_date, fiscal_year, currency,
        document_id,
        status, net_total, vat_total, tds_total, payable_total, fx_rate, payable_total_npr, entered_by)
     VALUES ($1, $2, 'bill', $3, $4, '2026-11-06', '2083/84', 'NPR', $5, 'approved', 1000.00, 0, 0,
             1000.00, 1, 1000.00, $6) RETURNING id`,
    [tenantId, organizationId, vendorId, `INV-${randomUUID()}`, billDocumentId, recorder],
  );
  const { id: openItemId } = await run<{ id: string }>(
    base,
    `INSERT INTO app.open_items
       (tenant_id, organization_id, side, direction, vendor_party_id, source_type, source_id, currency, amount,
        amount_npr, fx_rate, document_date)
     VALUES ($1, $2, 'payable', 'credit', $3, 'vendor_bill', $4, 'NPR', 1000.00, 1000.00, 1, '2026-11-06')
     RETURNING id`,
    [tenantId, organizationId, vendorId, billId],
  );
  const { id: evidenceId } = await run<{ id: string }>(
    base,
    `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
     VALUES ($1, $2, 'test_memo', $3) RETURNING id`,
    [tenantId, organizationId, randomUUID()],
  );
  const { id: vendorBankAccountId } = await run<{ id: string }>(
    base,
    `INSERT INTO app.vendor_bank_accounts
       (tenant_id, vendor_id, bank_name, account_name, account_number_enc, account_fingerprint, last4, status,
        proposed_by, proposed_via, verified_by, callback_evidence_document_id)
     VALUES ($1, $2, 'Nabil Bank', 'Himal Supplies', '\\x00', $3, '4321', 'active', $4, 'staff', $5, $6)
     RETURNING id`,
    [tenantId, vendorId, `fp-${randomUUID()}`, recorder, confirmer, evidenceId],
  );
  const { id: requestId } = await run<{ id: string }>(
    base,
    `INSERT INTO app.payment_requests
       (tenant_id, organization_id, number, number_seq, fiscal_year, vendor_id, payment_type, currency,
        total_amount, from_bank_account_id, vendor_bank_account_id, bank_last4, status, requested_by)
     VALUES ($1, $2, $3, 1, '2083/84', $4, 'settlement', 'NPR', 1000.00, $5, $6, '4321', 'approved', $7)
     RETURNING id`,
    [
      tenantId,
      organizationId,
      `PAY-${randomUUID()}`,
      vendorId,
      bankAccountId,
      vendorBankAccountId,
      recorder,
    ],
  );
  const { id: requestLineId } = await run<{ id: string }>(
    base,
    `INSERT INTO app.payment_request_lines
       (tenant_id, organization_id, payment_request_id, line_no, open_item_id, amount)
     VALUES ($1, $2, $3, 1, $4, 1000.00) RETURNING id`,
    [tenantId, organizationId, requestId, openItemId],
  );
  return {
    tenantId,
    organizationId,
    recorder,
    vendorId,
    bankAccountId,
    vendorBankAccountId,
    requestId,
    requestLineId,
    openItemId,
  };
}

async function insertPayout(
  scope: Scope,
  sourceKind = 'advance',
): Promise<{ payoutId: string; lineId: string }> {
  return inTx(scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.payouts
         (tenant_id, organization_id, payee_kind, vendor_id, payment_request_id, method,
          from_bank_account_id, payee_bank_last4, currency, amount, paid_on, bank_reference, recorded_by)
       VALUES ($1, $2, 'vendor', $3, $4, 'bank_transfer', $5, '4321', 'NPR', 400.00,
               '2026-12-01', $6, $7) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        scope.vendorId,
        scope.requestId,
        scope.bankAccountId,
        `TX-${randomUUID()}`,
        scope.recorder,
      ],
    );
    const payoutId = rows[0]!.id;
    const line = await c.query<{ id: string }>(
      `INSERT INTO app.payout_lines
         (tenant_id, organization_id, payout_id, line_no, source_kind, payment_request_line_id, open_item_id, amount)
       VALUES ($1, $2, $3, 1, $4, NULL, NULL, 400.00) RETURNING id`,
      [scope.tenantId, scope.organizationId, payoutId, sourceKind],
    );
    return { payoutId, lineId: line.rows[0]!.id };
  });
}

const CHECK = (constraint: string) => ({ code: '23514', constraint });

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:payout-advance-lines-test'],
    ['bos.correlation_id', 'payout-advance-lines-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
  }
  await bosAdmin.end();
  app = new Pool({ connectionString: testDb.appUrl, max: 4 });
});

afterAll(async () => {
  await app?.end();
  await testDb?.drop();
});

describe('payout advance source lines', () => {
  it('D1 an advance line with no source ids is stored', async () => {
    const scope = await newScope();
    const { lineId } = await insertPayout(scope);
    expect(lineId).toEqual(expect.any(String));
    const stored = await run<{
      sourceKind: string;
      paymentRequestLineId: string | null;
      openItemId: string | null;
    }>(
      scope,
      `SELECT source_kind AS "sourceKind", payment_request_line_id AS "paymentRequestLineId",
              open_item_id AS "openItemId"
         FROM app.payout_lines WHERE id = $1`,
      [lineId],
    );
    expect(stored).toEqual({ sourceKind: 'advance', paymentRequestLineId: null, openItemId: null });
  });

  it('D2 an unknown line kind is still refused', async () => {
    const scope = await newScope();
    await expect(insertPayout(scope, 'refund')).rejects.toMatchObject(
      CHECK('payout_lines_source_kind_check'),
    );
  });
});
