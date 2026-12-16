import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';
import { bankAccount } from './bank.cross-tenant';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/bank/reconciliations'],
    controlRoute: 'GET /v1/bank/reconciliations/:id',
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      const bankAccountId = await bankAccount(ctx);
      const id = await inBuilderTx(ctx, scope, async (client) => {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.bank_reconciliations
             (tenant_id, organization_id, bank_account_id, as_of_date, statement_balance, book_balance, prepared_by)
           VALUES ($1, $2, $3, '2026-12-01', '0.00', '0.00', $4)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, bankAccountId, ctx.userA],
        );
        return rows[0]?.id;
      });
      if (id === undefined) throw new Error('no bank reconciliation was written');
      return { id, statementLineId: randomUUID(), groupId: randomUUID() };
    },
    bodies: {
      'POST /v1/bank/reconciliations/:id/match': {
        expectedVersion: 1,
        statementLineIds: [randomUUID()],
        journalLineIds: [randomUUID()],
      },
      'POST /v1/bank/reconciliations/:id/unmatch': {
        expectedVersion: 1,
        groupId: randomUUID(),
      },
      'POST /v1/bank/reconciliations/:id/exclude': {
        expectedVersion: 1,
        statementLineId: randomUUID(),
        reason: 'Cross-tenant probe',
      },
      'POST /v1/bank/reconciliations/:id/submit': { expectedVersion: 1 },
      'POST /v1/bank/reconciliations/:id/reopen': {
        expectedVersion: 1,
        reason: 'Cross-tenant probe',
      },
    },
  },
];
