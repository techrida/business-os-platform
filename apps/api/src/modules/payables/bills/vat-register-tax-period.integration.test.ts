// Integration test of the purchase VAT register selecting by the stored tax period (P7 unit F21, R2) on a real
// Postgres: an approved bill dated in the previous month but with its tax period in this month appears only in this
// month's register. Run with:
//   pnpm --filter @bos/api exec vitest run src/modules/payables/bills/vat-register-tax-period.integration.test.ts
import 'reflect-metadata';

import {
  createExpenseAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { bsPeriodsOf } from '@bos/locale';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { LedgerService } from '../../ledger/ledger.service';
import { VendorBillsService } from './vendor-bills.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;

const periods = bsPeriodsOf('2083/84');
const periodOf = (day: string) => {
  const hit = periods.find((p) => p.start <= day && day <= p.end);
  if (hit === undefined) throw new Error(`no period for ${day}`);
  return hit;
};
const M = periodOf('2026-11-25');
const Mprev = periodOf('2026-10-25');

const current = { scope: undefined as unknown as TxScope };
const caller = {
  current: () => ({
    scope: current.scope,
    actor: {
      kind: 'user' as const,
      id: '00000000-0000-4000-8000-000000000001',
      correlationId: 'test',
    },
    principal: {} as Principal,
  }),
};
const service = () =>
  new VendorBillsService(
    db,
    {} as never,
    {} as never,
    {} as never,
    caller,
    () => new Date('2026-11-09T04:00:00Z'),
    new LedgerService(),
  );

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('purchase VAT register tax period', () => {
  it('R2 a late bill counts in the month of its tax period', async () => {
    const tenant = await createTenantWithEntity(appPool, { code: 'VR2', name: 'Register tenant' });
    const scope: TxScope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
    current.scope = scope;
    const { userId } = await createStaffUser(appPool, {
      ...scope,
      idpOrgId: tenant.idpOrgId,
      roleKeys: ['accountant'],
    });
    const { userId: approverId } = await createStaffUser(appPool, {
      ...scope,
      idpOrgId: tenant.idpOrgId,
      roleKeys: ['accountant'],
    });
    const { partyId: vendorId } = await createParty(appPool, {
      tenantId: scope.tenantId,
      kind: 'vendor',
      organizationId: scope.organizationId,
    });
    const expenseId = (await createExpenseAccount(appPool, scope)).id;
    let vatCodeId = '';
    let documentId = '';
    await withTx(db, scope, systemActor('test'), async (tx) => {
      await tx.execute(sql`
        UPDATE app.parties SET legal_name = 'Everest Suppliers', pan_vat_no = '400000001', country = 'NP'
        WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${vendorId}::uuid`);
      await tx.execute(sql`
        INSERT INTO app.vendors (id, tenant_id, status, created_by, approved_by)
        VALUES (${vendorId}::uuid, ${scope.tenantId}::uuid, 'approved',
                ${userId}::uuid, ${approverId}::uuid)`);
      await tx.execute(sql`
        INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
        VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${vendorId}::uuid, true)`);
      const code = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
        VALUES (${scope.tenantId}::uuid, 'VAT13', 'VAT 13% Creditable', 'vat', 1300, true, '2000-01-01')
        RETURNING id`);
      vatCodeId = code.rows[0]!.id;
      const doc = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
        VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, 'vendor_bill_intake', ${vendorId}::uuid)
        RETURNING id`);
      documentId = doc.rows[0]!.id;
    });
    await withTx(db, scope, systemActor('test'), async (tx) => {
      const bill = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.vendor_bills
          (tenant_id, organization_id, kind, vendor_id, vendor_invoice_no, invoice_date, tax_period_date,
           fiscal_year, currency, document_id, status, match_status, net_total, vat_total, tds_total,
           payable_total, fx_rate, payable_total_npr, entered_by)
        VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, 'bill', ${vendorId}::uuid,
                'INV-LATE-1', '2026-10-20', ${M.start}::date, '2083/84', 'NPR', ${documentId}::uuid,
                'approved', 'not_required', 1000.00, 130.00, 0.00, 1130.00, 1, 1130.00, ${userId}::uuid)
        RETURNING id`);
      await tx.execute(sql`
        INSERT INTO app.vendor_bill_lines
          (tenant_id, organization_id, vendor_bill_id, line_no, description, account_id, quantity,
           unit_price, net_amount, tax_code_id, vat_amount, tds_amount)
        VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${bill.rows[0]!.id}::uuid,
                1, 'Consulting', ${expenseId}::uuid, 1, 1000.00, 1000.00, ${vatCodeId}::uuid, 130.00, 0.00)`);
    });

    const inPrev = await service().vatRegister(Mprev.start, Mprev.end);
    const inM = await service().vatRegister(M.start, M.end);
    expect(inPrev.rows).toEqual([]);
    expect(inM.rows).toHaveLength(1);
    expect(inM.rows[0]).toMatchObject({
      invoiceDate: '2026-10-20',
      taxableAmount: '1000.00',
      vatAmount: '130.00',
    });
    expect(inM.total).toEqual({ taxableAmount: '1000.00', vatAmount: '130.00' });
  });
});
