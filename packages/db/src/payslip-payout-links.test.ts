// 0660_payslip_payout_links (P7 unit F32): the check constraints and foreign keys of salary payouts on a migrated
// database. D1 a payslip line needs its payslip; D2 a payroll run link only on an employee payment; D3 the three
// foreign keys exist; D4 a final payslip can be marked paid by bos_app.
// Run with: pnpm --filter @bos/db exec vitest run src/payslip-payout-links.test.ts
import { randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createCompanyBankAccount,
  createParty,
  createStaffUser,
  inFixtureTx,
} from './testing/fixtures.js';
import { createPayrollBase } from './testing/payroll-fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

interface Base extends Scope {
  userId: string;
  idpOrgId: string;
  employeeId: string;
  bankId: string;
  runId: string;
  payslipId: string;
  payoutId: string;
}

async function inTx<T>(
  pool: Pool,
  scope: Scope,
  actor: { kind: string; id: string },
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  return inFixtureTx(pool, { ...scope, actor }, fn);
}

async function base(): Promise<Base> {
  const b = await createPayrollBase(appPool, {
    month: 1,
    bsMonth: 8,
    start: '2026-11-17',
    end: '2026-12-16',
    actorAsUser: true,
    includeEmployee: true,
    employeeName: 'Salary Person',
    runStatus: 'draft',
  });
  const scope = { tenantId: b.tenantId, organizationId: b.organizationId };
  const bank = await createCompanyBankAccount(appPool, {
    ...scope,
    name: 'Payroll',
    last4: '9999',
  });
  const ids = await inTx(appPool, scope, { kind: 'user', id: b.userId }, async (c) => {
    const slip = await c.query<{ id: string }>(
      `INSERT INTO app.payslips
         (tenant_id, organization_id, run_id, employee_id, gross, deductions, net, status)
       VALUES ($1, $2, $3, $4, '50000.00', '5000.00', '45000.00', 'final') RETURNING id`,
      [scope.tenantId, scope.organizationId, b.runId!, b.employeeId!],
    );
    const payout = await c.query<{ id: string }>(
      `INSERT INTO app.payouts
         (tenant_id, organization_id, payee_kind, employee_id, direction, method, from_bank_account_id,
          payee_bank_last4, currency, amount, paid_on, status, recorded_by)
       VALUES ($1, $2, 'employee', $3, 'pay', 'bank_transfer', $4, '1111', 'NPR', '45000.00', '2026-12-16',
               'recorded', $5) RETURNING id`,
      [scope.tenantId, scope.organizationId, b.employeeId!, bank.id, b.userId],
    );
    await c.query(
      `INSERT INTO app.payout_lines
         (tenant_id, organization_id, payout_id, line_no, source_kind, amount)
       VALUES ($1, $2, $3, 1, 'advance', '45000.00')`,
      [scope.tenantId, scope.organizationId, payout.rows[0]!.id],
    );
    return {
      userId: b.userId,
      idpOrgId: b.idpOrgId,
      employeeId: b.employeeId!,
      bankId: bank.id,
      runId: b.runId!,
      payslipId: slip.rows[0]!.id,
      payoutId: payout.rows[0]!.id,
    };
  });
  return { ...scope, ...ids };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('0660_payslip_payout_links constraints', () => {
  it('D1 a payslip line needs its payslip', async () => {
    const b = await base();
    await expect(
      inTx(appPool, b, { kind: 'user', id: b.userId }, (c) =>
        c.query(
          `INSERT INTO app.payout_lines
             (tenant_id, organization_id, payout_id, line_no, source_kind, payslip_id, amount)
           VALUES ($1, $2, $3, 2, 'payslip', NULL, '45000.00')`,
          [b.tenantId, b.organizationId, b.payoutId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payout_lines_source_check' });
  });

  it('D2 a payroll run link only on an employee payment', async () => {
    const b = await base();
    const { partyId } = await createParty(appPool, {
      tenantId: b.tenantId,
      kind: 'vendor',
      organizationId: b.organizationId,
    });
    const { userId: approverId } = await createStaffUser(appPool, {
      tenantId: b.tenantId,
      organizationId: b.organizationId,
      idpOrgId: b.idpOrgId,
    });
    const ids = await inTx(appPool, b, { kind: 'user', id: b.userId }, async (c) => {
      await c.query(
        `UPDATE app.parties SET legal_name = 'Vendor Co', pan_vat_no = '800000001'
          WHERE tenant_id = $1 AND id = $2`,
        [b.tenantId, partyId],
      );
      await c.query(
        `INSERT INTO app.vendors (id, tenant_id, status, created_by, approved_by)
         VALUES ($1, $2, 'approved', $3, $4)`,
        [partyId, b.tenantId, b.userId, approverId],
      );
      await c.query(
        `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
         VALUES ($1, $2, $3, true)`,
        [b.tenantId, b.organizationId, partyId],
      );
      const vbank = await c.query<{ id: string }>(
        `INSERT INTO app.vendor_bank_accounts
           (tenant_id, vendor_id, bank_name, account_name, account_number_enc, account_fingerprint, last4,
            status, proposed_by, proposed_via)
         VALUES ($1, $2, 'Bank', 'Vendor Co', '\\x01'::bytea, $3, '4321', 'proposed', $4, 'staff')
         RETURNING id`,
        [b.tenantId, partyId, `fp-${randomUUID()}`, b.userId],
      );
      const req = await c.query<{ id: string }>(
        `INSERT INTO app.payment_requests
           (tenant_id, organization_id, vendor_id, payment_type, currency, total_amount, from_bank_account_id,
            vendor_bank_account_id, bank_last4, status, requested_by)
         VALUES ($1, $2, $3, 'settlement', 'NPR', '250.00', $4, $5, '4321', 'approved', $6)
         RETURNING id`,
        [b.tenantId, b.organizationId, partyId, b.bankId, vbank.rows[0]!.id, b.userId],
      );
      return { requestId: req.rows[0]!.id };
    });
    await expect(
      inTx(appPool, b, { kind: 'user', id: b.userId }, (c) =>
        c.query(
          `INSERT INTO app.payouts
             (tenant_id, organization_id, payee_kind, vendor_id, payment_request_id, direction, method,
              from_bank_account_id, payee_bank_last4, currency, amount, paid_on, status, recorded_by,
              payroll_run_id)
           VALUES ($1, $2, 'vendor', $3, $4, 'pay', 'bank_transfer', $5, '4321', 'NPR', '250.00',
                   '2026-12-16', 'recorded', $6, $7)`,
          [b.tenantId, b.organizationId, partyId, ids.requestId, b.bankId, b.userId, b.runId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payouts_payroll_run_check' });
  });

  it('D3 the three foreign keys exist', async () => {
    const { rows } = await ownerPool.query<{ conname: string; target: string }>(
      `SELECT c.conname, c.confrelid::regclass::text AS target
         FROM pg_constraint c
         JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = 'app'
          AND c.contype = 'f'
          AND c.conname = ANY($1::text[])
        ORDER BY c.conname`,
      [['payout_lines_payslip_fk', 'payouts_payroll_run_fk', 'payslips_paid_payout_fk']],
    );
    expect(rows).toEqual([
      { conname: 'payout_lines_payslip_fk', target: 'app.payslips' },
      { conname: 'payouts_payroll_run_fk', target: 'app.payroll_runs' },
      { conname: 'payslips_paid_payout_fk', target: 'app.payouts' },
    ]);
  });

  it('D4 a final payslip can be marked paid', async () => {
    const b = await base();
    const appUrlPool = new Pool({ connectionString: testDb.appUrl, max: 1 });
    try {
      await inTx(appUrlPool, b, { kind: 'user', id: b.userId }, (c) =>
        c.query(`UPDATE app.payslips SET paid_payout_id = $1 WHERE id = $2`, [
          b.payoutId,
          b.payslipId,
        ]),
      );
      const { rows } = await ownerPool.query<{ paid_payout_id: string | null; status: string }>(
        `SELECT paid_payout_id, status FROM app.payslips WHERE id = $1`,
        [b.payslipId],
      );
      expect(rows[0]).toEqual({ paid_payout_id: b.payoutId, status: 'final' });
    } finally {
      await appUrlPool.end();
    }
  });
});
