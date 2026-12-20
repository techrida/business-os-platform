import { createParty } from '@bos/db';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/payables/vendors'],
    build: async (ctx) => {
      const s = ctx.tenantA;
      const { partyId: id } = await createParty(ctx.ownerPool, { ...s, kind: 'vendor' });
      await inBuilderTx(ctx, s, async (client) => {
        await client.query(
          "INSERT INTO app.vendors (id,tenant_id,status,created_by) VALUES ($1,$2,'draft',$3)",
          [id, s.tenantId, ctx.userA],
        );
        await client.query(
          'INSERT INTO app.vendor_accounts (tenant_id,organization_id,vendor_id,active) VALUES ($1,$2,$3,true)',
          [s.tenantId, s.organizationId, id],
        );
      });
      return { id };
    },
    queries: { 'GET /v1/payables/vendors/:id/statement': { from: '2026-11-01', to: '2026-12-05' } },
  },
];
