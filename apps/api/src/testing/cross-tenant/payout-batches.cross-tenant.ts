import { randomInt, randomUUID } from 'node:crypto';

import { createStaffUser } from '@bos/db';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/payout-batches'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const { userId: creator } = await createStaffUser(ctx.ownerPool, {
        ...scope,
        idpOrgId: ctx.tenantA.idpOrgId,
      });
      const tag = randomUUID().slice(0, 8);
      const seq = randomInt(1, 2_147_000_000);
      return inBuilderTx(ctx, scope, async (client) => {
        const bank = await client.query<{ id: string }>(
          `INSERT INTO app.company_bank_accounts (tenant_id, organization_id, name, bank_name, last4, currency, status)
           VALUES ($1, $2, $3, 'Probe Bank', 'CTP1', 'NPR', 'active') RETURNING id`,
          [scope.tenantId, scope.organizationId, `Cross tenant batch ${tag}`],
        );
        const batch = await client.query<{ id: string }>(
          `INSERT INTO app.payout_batches (tenant_id, organization_id, number, seq, fiscal_year,
             from_bank_account_id, currency, created_by)
           VALUES ($1, $2, $3, $4, '2026/27', $5, 'NPR', $6) RETURNING id`,
          [scope.tenantId, scope.organizationId, `PB-CT-${tag}`, seq, bank.rows[0]!.id, creator],
        );
        return { id: batch.rows[0]!.id };
      });
    },
    bodies: {
      'POST /v1/payout-batches/:id/export': { expectedVersion: 1 },
      'POST /v1/payout-batches/:id/confirm': {
        expectedVersion: 1,
        results: [{ payoutId: '00000000-0000-4000-8000-000000000001', outcome: 'paid' }],
      },
      'POST /v1/payout-batches/:id/cancel': { expectedVersion: 1 },
    },
  },
];
