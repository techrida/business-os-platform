// Record builder of the cross-tenant suite for the unified parties API (v0.8.0, 0981): a party of tenant A
// with one live contact, so every addressable /v1/parties route addresses a real row.
import { createParty } from '@bos/db';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/parties', '/v1/parties/:id/contacts'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const { partyId } = await createParty(ctx.ownerPool, {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        kind: 'customer',
      });
      return inBuilderTx(ctx, scope, async (client) => {
        const contact = await client.query<{ id: string }>(
          `INSERT INTO app.party_contacts (tenant_id, party_id, full_name, email_norm, country)
           VALUES ($1, $2, 'Cross tenant contact', 'cross-tenant@example.com', 'NP') RETURNING id`,
          [scope.tenantId, partyId],
        );
        return { id: partyId, contactId: contact.rows[0]!.id };
      });
    },
    bodies: {
      'PATCH /v1/parties/:id': { expectedVersion: 1, legalName: 'Cross tenant probe' },
      'POST /v1/parties/:id/roles': { role: 'vendor' },
      'POST /v1/parties/:id/contacts': { fullName: 'Cross tenant probe' },
      'PATCH /v1/parties/:id/contacts/:contactId': {
        expectedVersion: 1,
        title: 'Cross tenant probe',
      },
      'DELETE /v1/parties/:id/contacts/:contactId': { expectedVersion: 1 },
    },
  },
];
