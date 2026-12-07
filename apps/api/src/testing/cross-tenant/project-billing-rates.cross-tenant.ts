// Record builder of the cross-tenant suite for a project's billing rate routes (P7 unit C22). The other new routes,
// GET/POST /v1/projects/:id/billing-rates and GET /v1/projects/:id/billable-time, fall in the '/v1/projects' family,
// which is pending.
import { randomUUID } from 'node:crypto';

import { createParty } from '@bos/db';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/projects/:id/billing-rates'],
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      const { partyId } = await createParty(ctx.ownerPool, {
        tenantId: scope.tenantId,
        kind: 'customer',
        organizationId: scope.organizationId,
      });
      const id = randomUUID();
      const rateId = await inBuilderTx(ctx, scope, async (client) => {
        // The project's customer FK points at app.customers, whose id is the party's.
        await client.query(
          `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, address_line, address_city)
           VALUES ($1, $2, $3, 'Cross tenant probe', 'cross tenant probe', 'Durbar Marg 1', 'Kathmandu')`,
          [partyId, scope.tenantId, `CUS-${partyId.slice(0, 8)}`],
        );
        await client.query(
          `INSERT INTO app.projects
             (id, tenant_id, organization_id, code, name, origin, type, customer_party_id, project_manager_user_id,
              manual_reason)
           VALUES ($1, $2, $3, $4, 'Cross tenant probe', 'manual', 'software', $5, $6, 'Cross tenant probe')`,
          [id, scope.tenantId, scope.organizationId, `XT-${id.slice(0, 8)}`, partyId, ctx.userA],
        );
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.project_billing_rates
             (tenant_id, organization_id, project_id, user_id, currency, hourly_rate, effective_from, created_by)
           VALUES ($1, $2, $3, NULL, 'NPR', 1500, '2026-01-01', $4)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, id, ctx.userA],
        );
        return rows[0]!.id;
      });
      return { id, rateId };
    },
    bodies: {
      'POST /v1/projects/:id/billing-rates/:rateId/end': {
        effectiveTo: '2026-12-31',
        endReason: 'Cross tenant probe',
        expectedVersion: 1,
      },
    },
  },
];
