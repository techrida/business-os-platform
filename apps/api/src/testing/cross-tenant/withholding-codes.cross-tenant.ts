// Record builder of the cross-tenant suite for the withholding code editor routes (P7 unit F20).
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/withholding-codes'],
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      // The suite builds more than once: each build gets its own code, so periods never overlap.
      const code = `XT-${randomUUID().slice(0, 8).toUpperCase()}`;
      const id = await inBuilderTx(ctx, scope, async (client) => {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.withholding_codes (tenant_id, code, name, applies_to, rate_bp, effective_from)
           VALUES ($1, $2, 'Cross tenant probe', 'payable', 150, '2020-01-01') RETURNING id`,
          [scope.tenantId, code],
        );
        return rows[0]?.id;
      });
      if (id === undefined) throw new Error('withholding code builder made no row');
      return { id };
    },
    bodies: {
      'PATCH /v1/withholding-codes/:id': { expectedVersion: 1, name: 'Cross tenant probe' },
      'POST /v1/withholding-codes/:id/retire': { expectedVersion: 1 },
    },
  },
];
