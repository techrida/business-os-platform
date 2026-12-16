// Record builders for the five finance route families added by F17. The suite sends each parameterized staff route
// as tenant B and proves that an existing tenant A record is refused.
import { randomUUID } from 'node:crypto';

import { createParty, createStaffUser } from '@bos/db';
import { bsPeriodsOf, bsYearRange, fiscalYearOf } from '@bos/locale';

import { inBuilderTx, type CrossTenantBuilder, type CrossTenantContext } from './builder';

const scopeOf = (ctx: CrossTenantContext) => ({
  tenantId: ctx.tenantA.tenantId,
  organizationId: ctx.tenantA.organizationId,
});

const RECEIPT_BANK_ID = '00000000-0000-4000-8000-00000000f170';

export async function bankAccount(ctx: CrossTenantContext, id?: string): Promise<string> {
  const scope = scopeOf(ctx);
  return inBuilderTx(ctx, scope, async (client) => {
    const row = await client.query<{ id: string }>(
      `INSERT INTO app.company_bank_accounts (id, tenant_id, organization_id, name, bank_name, last4, currency)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, 'Cross Tenant Bank', 'XT01', 'NPR')
       ON CONFLICT (id) DO NOTHING RETURNING id`,
      [id ?? null, scope.tenantId, scope.organizationId, `Cross tenant bank ${randomUUID()}`],
    );
    if (row.rows[0] !== undefined) return row.rows[0].id;
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM app.company_bank_accounts WHERE tenant_id = $1 AND organization_id = $2 AND id = $3`,
      [scope.tenantId, scope.organizationId, id],
    );
    return existing.rows[0]!.id;
  });
}

async function ensureCurrentOpenPeriod(ctx: CrossTenantContext): Promise<void> {
  const scope = scopeOf(ctx);
  await inBuilderTx(ctx, scope, async (client) => {
    const today = await client.query<{ today: string }>('SELECT CURRENT_DATE::text AS today');
    const day = today.rows[0]!.today;
    const fiscalYear = fiscalYearOf(new Date(`${day}T12:00:00+05:45`));
    const range = bsYearRange(fiscalYear);
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO app.fiscal_years
         (tenant_id, organization_id, label, start_date, end_date, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id, organization_id, label) DO NOTHING
       RETURNING id`,
      [scope.tenantId, scope.organizationId, fiscalYear, range.start, range.end, ctx.userA],
    );
    const year =
      inserted.rows[0] ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM app.fiscal_years
         WHERE tenant_id = $1 AND organization_id = $2 AND label = $3`,
          [scope.tenantId, scope.organizationId, fiscalYear],
        )
      ).rows[0];
    if (year === undefined)
      throw new Error('Cross-tenant bank fixture could not create a fiscal year');

    for (const period of bsPeriodsOf(fiscalYear)) {
      await client.query(
        `INSERT INTO app.fiscal_periods
           (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (tenant_id, organization_id, fiscal_year_id, period_no) DO NOTHING`,
        [
          scope.tenantId,
          scope.organizationId,
          year.id,
          period.periodNo,
          period.bsYear,
          period.bsMonth,
          period.name,
          period.start,
          period.end,
        ],
      );
    }
  });
}

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/cash-accounts'],
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      return inBuilderTx(ctx, scope, async (client) => {
        const row = await client.query<{ id: string }>(
          `INSERT INTO app.cash_accounts (tenant_id, organization_id, name, currency)
           VALUES ($1, $2, $3, 'NPR') RETURNING id`,
          [scope.tenantId, scope.organizationId, `Cross tenant cash ${randomUUID()}`],
        );
        return { id: row.rows[0]!.id };
      });
    },
    bodies: {
      'PATCH /v1/cash-accounts/:id': {
        expectedVersion: 1,
        account: { name: 'Cross tenant cash renamed' },
      },
      'POST /v1/cash-accounts/:id/retire': { expectedVersion: 1 },
    },
  },
  {
    families: ['/v1/bank/accounts'],
    build: async (ctx) => ({ id: await bankAccount(ctx) }),
    controlRoute: 'GET /v1/bank/accounts/:id/book',
    queries: {
      'GET /v1/bank/accounts/:id/book': {
        kind: 'bank',
        from: '2026-12-01',
        to: '2026-12-31',
        limit: '25',
        offset: '0',
      },
    },
    bodies: {
      'POST /v1/bank/accounts/:id/payroll-mark': { isPayrollAccount: true },
    },
  },
  {
    families: ['/v1/bank/entries'],
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      await ensureCurrentOpenPeriod(ctx);
      const bankId = await bankAccount(ctx);
      const { userId: recorder } = await createStaffUser(ctx.ownerPool, {
        ...scope,
        idpOrgId: ctx.tenantA.idpOrgId,
        roleKeys: ['accountant'],
      });
      return inBuilderTx(ctx, scope, async (client) => {
        const row = await client.query<{ id: string }>(
          `INSERT INTO app.bank_entries
             (tenant_id, organization_id, kind, from_bank_account_id, amount, currency, entry_date, status, recorded_by)
           VALUES ($1, $2, 'bank_charge', $3, 1, 'NPR', current_date, 'recorded', $4) RETURNING id`,
          [scope.tenantId, scope.organizationId, bankId, recorder],
        );
        return { id: row.rows[0]!.id };
      });
    },
    bodies: {
      'POST /v1/bank/entries/:id/confirm': { expectedVersion: 1 },
      'POST /v1/bank/entries/:id/reverse': {
        expectedVersion: 1,
        reason: 'Cross tenant probe',
      },
    },
  },
  {
    families: ['/v1/bank/cheques'],
    controlRoute: 'POST /v1/bank/cheques/:id/clear',
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      const bankId = await bankAccount(ctx, RECEIPT_BANK_ID);
      return inBuilderTx(ctx, scope, async (client) => {
        const row = await client.query<{ id: string }>(
          `INSERT INTO app.cheques
             (tenant_id, organization_id, direction, bank_account_id, cheque_no, cheque_date, amount, currency,
              party_name, status)
           VALUES ($1, $2, 'issued', $3, $4, current_date, 1, 'NPR', 'Cross tenant probe', 'open') RETURNING id`,
          [scope.tenantId, scope.organizationId, bankId, `XT-${randomUUID()}`],
        );
        return { id: row.rows[0]!.id };
      });
    },
    bodies: {
      'POST /v1/bank/cheques/:id/clear': { expectedVersion: 1, clearedOn: '2026-12-15' },
      'POST /v1/bank/cheques/:id/bounce': { expectedVersion: 1, reason: 'Cross tenant probe' },
      'POST /v1/bank/cheques/:id/cancel': {
        expectedVersion: 1,
        status: 'cancelled',
        reason: 'Cross tenant probe',
      },
    },
  },
  {
    families: ['/v1/receipt-deposits'],
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      await ensureCurrentOpenPeriod(ctx);
      const bankId = await bankAccount(ctx, RECEIPT_BANK_ID);
      const { partyId: customerId } = await createParty(ctx.ownerPool, {
        tenantId: scope.tenantId,
        kind: 'customer',
        organizationId: scope.organizationId,
      });
      const { userId: verifier } = await createStaffUser(ctx.ownerPool, {
        ...scope,
        idpOrgId: ctx.tenantA.idpOrgId,
        roleKeys: ['finance'],
      });
      return inBuilderTx(ctx, scope, async (client) => {
        const token = randomUUID().replaceAll('-', '').slice(0, 12);
        const row = await client.query<{ id: string }>(
          `INSERT INTO app.payments
             (tenant_id, organization_id, customer_party_id, status, method, currency, amount, tds_withheld,
              received_on, fx_rate, amount_npr, tds_npr, submitted_by, channel, verified_by, verified_at,
              number, seq, fiscal_year)
           VALUES ($1, $2, $3, 'verified', 'cash', 'NPR', 1, 0, current_date, 1, 1, 0, $4, 'staff', $5,
                   now(), $6, 1, $7) RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            customerId,
            ctx.userA,
            verifier,
            `RCPT-XT-${token}-00001`,
            `XT-${token}`,
          ],
        );
        return { paymentId: row.rows[0]!.id, bankId };
      });
    },
    controlRoute: 'POST /v1/receipt-deposits/:paymentId/assign',
    bodies: {
      'POST /v1/receipt-deposits/:paymentId/assign': {
        expectedVersion: 1,
        depositBankAccountId: RECEIPT_BANK_ID,
      },
    },
  },
];
