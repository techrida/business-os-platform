// Integration tests for 0615_tax_returns (P7 unit F21) on a real, empty Postgres started by Testcontainers.
// Run with: pnpm --filter @bos/db exec vitest run src/tax-schema.test.ts
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createCompanyBankAccount,
  createStaffUser,
  createTenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  userId: string;
  bankAccountId: string;
  periodId: string;
}

async function inTx<T>(
  scope: Pick<Scope, 'tenantId' | 'organizationId'>,
  fn: (c: PoolClient) => Promise<T>,
) {
  const client = await app.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('bos.tenant_id', $1, true)", [scope.tenantId]);
    await client.query("SELECT set_config('bos.organization_id', $1, true)", [
      scope.organizationId,
    ]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function run<T extends object = { id: string }>(
  scope: Pick<Scope, 'tenantId' | 'organizationId'>,
  query: string,
  params: unknown[] = [],
): Promise<T> {
  return inTx(scope, async (client) => {
    const { rows } = await client.query<T>(query, params);
    return rows[0] as T;
  });
}

async function newScope(): Promise<Scope> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(app);
  const { userId } = await createStaffUser(app, { tenantId, organizationId, idpOrgId });
  const { id: bankAccountId } = await createCompanyBankAccount(app, { tenantId, organizationId });
  const year = await run(
    { tenantId, organizationId },
    `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
     VALUES ($1, $2, '2083/84', '2026-07-17', '2027-07-16') RETURNING id`,
    [tenantId, organizationId],
  );
  const period = await run(
    { tenantId, organizationId },
    `INSERT INTO app.fiscal_periods
       (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
     VALUES ($1, $2, $3, 4, 2083, 8, 'Kartik 2083', '2026-10-18', '2026-11-16') RETURNING id`,
    [tenantId, organizationId, year.id],
  );
  return { tenantId, organizationId, userId, bankAccountId, periodId: period.id };
}

const CHECK = (constraint: string) => ({ code: '23514', constraint });
const UNIQUE = (constraint: string) => ({ code: '23505', constraint });

async function insertReturn(
  scope: Scope,
  overrides: { kind?: string; revision?: number; status?: string } = {},
): Promise<string> {
  const row = await run(
    scope,
    `INSERT INTO app.tax_returns (tenant_id, organization_id, kind, fiscal_period_id, revision, status)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [
      scope.tenantId,
      scope.organizationId,
      overrides.kind ?? 'vat',
      scope.periodId,
      overrides.revision ?? 1,
      overrides.status ?? 'draft',
    ],
  );
  return row.id;
}

async function insertPayout(scope: Scope): Promise<string> {
  const row = await run(
    scope,
    `INSERT INTO app.payouts
       (tenant_id, organization_id, payee_kind, method, from_bank_account_id, currency, amount,
        paid_on, recorded_by)
     VALUES ($1, $2, 'tax_authority', 'bank_transfer', $3, 'NPR', 10.00, '2026-11-20', $4)
     RETURNING id`,
    [scope.tenantId, scope.organizationId, scope.bankAccountId, scope.userId],
  );
  return row.id;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:tax-schema-test'],
    ['bos.correlation_id', 'tax-schema-test-0001'],
  ]) {
    await admin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
  }
  await admin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 4 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('tax_returns and tax_payments rows and checks', () => {
  it('D1 tax returns refuse a second revision number, an unknown kind and a filing without its reference', async () => {
    const scope = await newScope();
    const id = await insertReturn(scope);
    await expect(insertReturn(scope)).rejects.toMatchObject(
      UNIQUE('tax_returns_tenant_org_kind_period_revision_unique'),
    );
    await expect(insertReturn(scope, { kind: 'gst', revision: 2 })).rejects.toMatchObject(
      CHECK('tax_returns_kind_check'),
    );
    await run(scope, `UPDATE app.tax_returns SET status = 'prepared' WHERE id = $1`, [id]);
    await expect(
      run(scope, `UPDATE app.tax_returns SET status = 'filed' WHERE id = $1`, [id]),
    ).rejects.toMatchObject(CHECK('tax_returns_filed_check'));
  });

  it('D2 a filed return keeps its content and only becomes amended', async () => {
    const scope = await newScope();
    const id = await insertReturn(scope);
    await run(scope, `UPDATE app.tax_returns SET status = 'prepared' WHERE id = $1`, [id]);
    await run(
      scope,
      `UPDATE app.tax_returns
          SET status = 'filed', filed_on = '2026-11-20', filed_by = $2, filing_reference = 'IRD-001'
        WHERE id = $1`,
      [id, scope.userId],
    );
    await expect(
      run(
        scope,
        `UPDATE app.tax_returns SET figures = '{"outputVatNpr":"1.00"}'::jsonb WHERE id = $1`,
        [id],
      ),
    ).rejects.toMatchObject(CHECK('tax_returns_frozen_check'));
    await expect(
      run(scope, `UPDATE app.tax_returns SET status = 'draft' WHERE id = $1`, [id]),
    ).rejects.toMatchObject(CHECK('tax_returns_status_transition_check'));
    await run(scope, `UPDATE app.tax_returns SET status = 'amended' WHERE id = $1`, [id]);
    await expect(
      run(scope, `UPDATE app.tax_returns SET filing_reference = 'IRD-002' WHERE id = $1`, [id]),
    ).rejects.toMatchObject(CHECK('tax_returns_frozen_check'));
    await expect(
      run(scope, `DELETE FROM app.tax_returns WHERE id = $1`, [id]),
    ).rejects.toMatchObject(CHECK('tax_returns_delete_check'));
  });

  it('D3 tax payments are append-only and positive', async () => {
    const scope = await newScope();
    const createPayment = (amount: string) =>
      inTx(scope, async (client) => {
        const payout = await client.query<{ id: string }>(
          `INSERT INTO app.payouts
             (tenant_id, organization_id, payee_kind, method, from_bank_account_id, currency, amount,
              paid_on, recorded_by)
           VALUES ($1, $2, 'tax_authority', 'bank_transfer', $3, 'NPR', 10.00, '2026-11-20', $4)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, scope.bankAccountId, scope.userId],
        );
        const payoutId = payout.rows[0]!.id;
        const payment = await client.query<{ id: string }>(
          `INSERT INTO app.tax_payments
             (tenant_id, organization_id, kind, fiscal_period_id, amount, payout_id, created_by)
           VALUES ($1, $2, 'vat', $3, $4, $5, $6) RETURNING id`,
          [scope.tenantId, scope.organizationId, scope.periodId, amount, payoutId, scope.userId],
        );
        const id = payment.rows[0]!.id;
        await client.query(
          `INSERT INTO app.payout_lines
             (tenant_id, organization_id, payout_id, line_no, source_kind, tax_payment_id, amount)
           VALUES ($1, $2, $3, 1, 'tax_liability', $4, $5)`,
          [scope.tenantId, scope.organizationId, payoutId, id, amount],
        );
        return id;
      });
    await expect(createPayment('0.00')).rejects.toMatchObject(CHECK('tax_payments_amount_check'));
    const paymentId = await createPayment('10.00');
    await expect(
      inTx(scope, (c) =>
        c.query(`UPDATE app.tax_payments SET amount = 20.00 WHERE id = $1`, [paymentId]),
      ),
    ).rejects.toMatchObject(CHECK('tax_payments_append_only'));
    await expect(
      inTx(scope, (c) => c.query(`DELETE FROM app.tax_payments WHERE id = $1`, [paymentId])),
    ).rejects.toMatchObject(CHECK('tax_payments_append_only'));
  });

  it('D4 a tax payout line names its tax payment; tenant B sees no tax row of tenant A', async () => {
    const scope = await newScope();
    const other = await newScope();
    await expect(
      inTx(scope, async (client) => {
        const payout = await client.query<{ id: string }>(
          `INSERT INTO app.payouts
             (tenant_id, organization_id, payee_kind, method, from_bank_account_id, currency, amount,
              paid_on, recorded_by)
           VALUES ($1, $2, 'tax_authority', 'bank_transfer', $3, 'NPR', 10.00, '2026-11-20', $4)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, scope.bankAccountId, scope.userId],
        );
        await client.query(
          `INSERT INTO app.payout_lines
             (tenant_id, organization_id, payout_id, line_no, source_kind, tax_payment_id, amount)
           VALUES ($1, $2, $3, 1, 'tax_liability', NULL, 10.00)`,
          [scope.tenantId, scope.organizationId, payout.rows[0]!.id],
        );
      }),
    ).rejects.toMatchObject(CHECK('payout_lines_source_check'));
    await inTx(scope, async (client) => {
      const payout = await client.query<{ id: string }>(
        `INSERT INTO app.payouts
           (tenant_id, organization_id, payee_kind, method, from_bank_account_id, currency, amount,
            paid_on, recorded_by)
         VALUES ($1, $2, 'tax_authority', 'bank_transfer', $3, 'NPR', 10.00, '2026-11-20', $4)
         RETURNING id`,
        [scope.tenantId, scope.organizationId, scope.bankAccountId, scope.userId],
      );
      const payoutId = payout.rows[0]!.id;
      const payment = await client.query<{ id: string }>(
        `INSERT INTO app.tax_payments
           (tenant_id, organization_id, kind, fiscal_period_id, amount, payout_id, created_by)
         VALUES ($1, $2, 'vat', $3, 10.00, $4, $5) RETURNING id`,
        [scope.tenantId, scope.organizationId, scope.periodId, payoutId, scope.userId],
      );
      await client.query(
        `INSERT INTO app.payout_lines
           (tenant_id, organization_id, payout_id, line_no, source_kind, tax_payment_id, amount)
         VALUES ($1, $2, $3, 1, 'tax_liability', $4, 10.00)`,
        [scope.tenantId, scope.organizationId, payoutId, payment.rows[0]!.id],
      );
    });
    const returns = await run<{ n: number }>(
      other,
      `SELECT count(*)::int AS n FROM app.tax_returns`,
    );
    const payments = await run<{ n: number }>(
      other,
      `SELECT count(*)::int AS n FROM app.tax_payments`,
    );
    expect(returns.n).toBe(0);
    expect(payments.n).toBe(0);
  });
});
