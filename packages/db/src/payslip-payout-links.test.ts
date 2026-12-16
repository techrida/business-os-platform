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
  createTenantWithEntity,
} from './testing/fixtures.js';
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
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', actor.kind],
      ['bos.actor_id', actor.id],
      ['bos.correlation_id', `payout-links-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ] as const) {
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

const NUMBERS = { seq: 0 };

async function base(): Promise<Base> {
  const tenant = await createTenantWithEntity(appPool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const { userId } = await createStaffUser(appPool, {
    ...scope,
    idpOrgId: tenant.idpOrgId,
  });
  const bank = await createCompanyBankAccount(appPool, { ...scope, name: 'Payroll', last4: '9999' });
  NUMBERS.seq += 1;
  const ids = await inTx(appPool, scope, { kind: 'user', id: userId }, async (c) => {
    const fy = await c.query<{ id: string }>(
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
       VALUES ($1, $2, '2083/84', '2026-07-17', '2027-07-16') RETURNING id`,
      [scope.tenantId, scope.organizationId],
    );
    const fp = await c.query<{ id: string }>(
      `INSERT INTO app.fiscal_periods
         (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
       VALUES ($1, $2, $3, 1, 2083, 8, 'Month 1', '2026-11-17', '2026-12-16') RETURNING id`,
      [scope.tenantId, scope.organizationId, fy.rows[0]!.id],
    );
    const ap = await c.query<{ id: string }>(
      `INSERT INTO app.attendance_periods
         (tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
       VALUES ($1, $2, '2026-11-17', '2026-12-16', 2083, 8, 'locked', now(), $3) RETURNING id`,
      [scope.tenantId, scope.organizationId, userId],
    );
    const reg = await c.query<{ id: string }>(
      `INSERT INTO app.payroll_input_registers
         (tenant_id, organization_id, period_id, status, locked_at, locked_by, source_digest, version_no, built_by)
       VALUES ($1, $2, $3, 'locked', now(), $4, 'digest', 1, $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, ap.rows[0]!.id, userId],
    );
    const emp = await c.query<{ id: string }>(
      `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, status)
       VALUES ($1, $2, $3, 'Salary Person', 'active') RETURNING id`,
      [scope.tenantId, scope.organizationId, `E-${randomUUID().slice(0, 8)}`],
    );
    const run = await c.query<{ id: string }>(
      `INSERT INTO app.payroll_runs
         (tenant_id, organization_id, fiscal_period_id, run_version, kind, is_trial,
          input_register_id, input_register_version, status, prepared_by)
       VALUES ($1, $2, $3, 1, 'regular', false, $4, 1, 'draft', $5) RETURNING id`,
      [scope.tenantId, scope.organizationId, fp.rows[0]!.id, reg.rows[0]!.id, userId],
    );
    const slip = await c.query<{ id: string }>(
      `INSERT INTO app.payslips
         (tenant_id, organization_id, run_id, employee_id, gross, deductions, net, status)
       VALUES ($1, $2, $3, $4, '50000.00', '5000.00', '45000.00', 'final') RETURNING id`,
      [scope.tenantId, scope.organizationId, run.rows[0]!.id, emp.rows[0]!.id],
    );
    const payout = await c.query<{ id: string }>(
      `INSERT INTO app.payouts
         (tenant_id, organization_id, payee_kind, employee_id, direction, method, from_bank_account_id,
          payee_bank_last4, currency, amount, paid_on, status, recorded_by)
       VALUES ($1, $2, 'employee', $3, 'pay', 'bank_transfer', $4, '1111', 'NPR', '45000.00', '2026-12-16',
               'recorded', $5) RETURNING id`,
      [scope.tenantId, scope.organizationId, emp.rows[0]!.id, bank.id, userId],
    );
    await c.query(
      `INSERT INTO app.payout_lines
         (tenant_id, organization_id, payout_id, line_no, source_kind, amount)
       VALUES ($1, $2, $3, 1, 'advance', '45000.00')`,
      [scope.tenantId, scope.organizationId, payout.rows[0]!.id],
    );
    return {
      userId,
      idpOrgId: tenant.idpOrgId,
      employeeId: emp.rows[0]!.id,
      bankId: bank.id,
      runId: run.rows[0]!.id,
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
        `INSERT INTO app.vendors (id, tenant_id, legal_name, pan, status, created_by, approved_by)
         VALUES ($1, $2, 'Vendor Co', '800000001', 'approved', $3, $4)`,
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
          [
            b.tenantId,
            b.organizationId,
            partyId,
            ids.requestId,
            b.bankId,
            b.userId,
            b.runId,
          ],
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
