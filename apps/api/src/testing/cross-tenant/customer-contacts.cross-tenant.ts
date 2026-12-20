// Record builder of the cross-tenant suite for the contact routes of a customer (unit C31): a customer of tenant A
// with one contact, so PATCH /:id/contacts/:contactId and POST .../remove address a real row.
import { createParty } from '@bos/db';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/customers/:id/contacts'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const { partyId } = await createParty(ctx.ownerPool, {
        tenantId: scope.tenantId,
        kind: 'customer',
      });
      return inBuilderTx(ctx, scope, async (client) => {
        await client.query(
          `INSERT INTO app.customers (id, tenant_id, relationship) VALUES ($1, $2, 'active')`,
          [partyId, scope.tenantId],
        );
        const contact = await client.query<{ id: string }>(
          `INSERT INTO app.party_contacts (tenant_id, party_id, full_name, email_norm, country)
           VALUES ($1, $2, 'Cross tenant contact', 'cross-tenant@example.com', 'NP') RETURNING id`,
          [scope.tenantId, partyId],
        );
        return { id: partyId, contactId: contact.rows[0]!.id };
      });
    },
    bodies: {
      'PATCH /v1/customers/:id/contacts/:contactId': {
        title: 'Cross tenant probe',
        expectedVersion: 1,
      },
      'POST /v1/customers/:id/contacts/:contactId/remove': { expectedVersion: 1 },
    },
  },
];
