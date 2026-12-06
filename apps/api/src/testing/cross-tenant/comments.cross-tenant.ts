// Record builder of the cross-tenant suite for the record comments (unit C01): one comment of tenant A on a real
// customer, so the edit and remove routes of /v1/comments/:id address a row its own tenant can reach.
import { createParty } from '@bos/db';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/comments'],
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      const { partyId } = await createParty(ctx.ownerPool, { ...scope, kind: 'customer' });
      return inBuilderTx(ctx, scope, async (client) => {
        // A customer's id is its party's.
        await client.query(
          `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, address_line, address_city)
           VALUES ($1, $2, $3, 'Cross tenant probe', 'cross tenant probe', 'Durbar Marg 1', 'Kathmandu')`,
          [partyId, scope.tenantId, `CUS-${partyId.slice(0, 8)}`],
        );
        const comment = await client.query<{ id: string }>(
          `INSERT INTO app.record_comments
             (tenant_id, organization_id, subject_type, subject_id, author_user_id, body)
           VALUES ($1, $2, 'customer', $3, $4, 'Cross tenant probe') RETURNING id`,
          [scope.tenantId, scope.organizationId, partyId, ctx.userA],
        );
        return { id: comment.rows[0]!.id };
      });
    },
    bodies: {
      'PATCH /v1/comments/:id': { body: 'Cross tenant probe', expectedVersion: 1 },
      'POST /v1/comments/:id/remove': { expectedVersion: 1 },
    },
  },
];
