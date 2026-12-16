// Record builder for the manual journal routes (P7 unit F10). Each build creates a fresh draft journal and two
// postable accounts in tenant A, so the GET control route proves the record exists before tenant B is probed.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

const scopeOf = (ctx: Parameters<CrossTenantBuilder['build']>[0]) => ({
  tenantId: ctx.tenantA.tenantId,
  organizationId: ctx.tenantA.organizationId,
});

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/gl/manual-journals'],
    controlRoute: 'GET /v1/gl/manual-journals/:id',
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      return inBuilderTx(ctx, scope, async (client) => {
        const debitAccount = await client.query<{ id: string }>(
          `INSERT INTO app.gl_accounts (tenant_id, organization_id, code, name, type, normal_side, effective_from)
           VALUES ($1, $2, $3, 'Cross tenant debit', 'expense', 'debit', '2026-01-01')
           RETURNING id`,
          [scope.tenantId, scope.organizationId, `X${randomUUID().slice(0, 8)}`],
        );
        const creditAccount = await client.query<{ id: string }>(
          `INSERT INTO app.gl_accounts (tenant_id, organization_id, code, name, type, normal_side, effective_from)
           VALUES ($1, $2, $3, 'Cross tenant credit', 'income', 'credit', '2026-01-01')
           RETURNING id`,
          [scope.tenantId, scope.organizationId, `X${randomUUID().slice(0, 8)}`],
        );
        const journal = await client.query<{ id: string }>(
          `INSERT INTO app.manual_journals (tenant_id, organization_id, kind, accounting_date, memo, prepared_by)
           VALUES ($1, $2, 'adjustment', '2026-11-09', 'Cross tenant record', $3)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, ctx.userA],
        );
        const journalId = journal.rows[0]!.id;
        await client.query(
          `INSERT INTO app.manual_journal_lines
             (tenant_id, organization_id, manual_journal_id, line_no, gl_account_id, side, currency,
              amount, fx_rate, amount_npr)
           VALUES ($1, $2, $3, 1, $4, 'debit', 'NPR', 100.00, 1.000000, 100.00),
                  ($1, $2, $3, 2, $5, 'credit', 'NPR', 100.00, 1.000000, 100.00)`,
          [
            scope.tenantId,
            scope.organizationId,
            journalId,
            debitAccount.rows[0]!.id,
            creditAccount.rows[0]!.id,
          ],
        );
        return { id: journalId };
      });
    },
    bodies: {
      'PATCH /v1/gl/manual-journals/:id': {
        expectedVersion: 1,
        journal: {
          kind: 'adjustment',
          accountingDate: '2026-11-09',
          memo: 'Cross tenant update probe',
          lines: [
            {
              glAccountId: '11111111-1111-4111-8111-111111111111',
              side: 'debit',
              currency: 'NPR',
              amount: '100.00',
              fxRate: '1',
            },
            {
              glAccountId: '22222222-2222-4222-8222-222222222222',
              side: 'credit',
              currency: 'NPR',
              amount: '100.00',
              fxRate: '1',
            },
          ],
        },
      },
      'POST /v1/gl/manual-journals/:id/submit': { expectedVersion: 1 },
      'POST /v1/gl/manual-journals/:id/discard': { expectedVersion: 1 },
      'POST /v1/gl/manual-journals/:id/reverse': {
        expectedVersion: 1,
        accountingDate: '2026-11-09',
        reason: 'Cross tenant reversal probe',
      },
    },
  },
];
