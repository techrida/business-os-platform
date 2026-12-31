import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from '../../testing/cross-tenant/builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/quote-requests'],
    controlRoute: 'GET /v1/quote-requests/:id',
    build: async (ctx) => {
      const id = await inBuilderTx(ctx, ctx.tenantA, async (client) => {
        await client.query(
          `INSERT INTO app.customers (id, tenant_id, relationship)
           VALUES ($1, $2, 'prospect') ON CONFLICT (id) DO NOTHING`,
          [ctx.portalA.partyId, ctx.tenantA.tenantId],
        );
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.quote_requests
             (tenant_id, organization_id, customer_id, request_number, status, currency_code, requested_by_user_id)
           VALUES ($1, $2, $3, 'QR-XT-' || substr(md5(random()::text), 1, 8), 'requested', 'NPR', $4)
           RETURNING id`,
          [
            ctx.tenantA.tenantId,
            ctx.tenantA.organizationId,
            ctx.portalA.partyId,
            ctx.portalA.userId,
          ],
        );
        return rows[0]!.id;
      });
      return { id };
    },
    bodies: {
      'POST /v1/quote-requests/:id/mark-converted': { quotationId: randomUUID() },
    },
  },
  {
    families: ['/v1/portal/quote-requests'],
    controlRoute: 'GET /v1/portal/quote-requests/:id',
    build: async (ctx) => {
      const id = await inBuilderTx(ctx, ctx.tenantA, async (client) => {
        await client.query(
          `INSERT INTO app.customers (id, tenant_id, relationship)
           VALUES ($1, $2, 'prospect') ON CONFLICT (id) DO NOTHING`,
          [ctx.portalA.partyId, ctx.tenantA.tenantId],
        );
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.quote_requests
             (tenant_id, organization_id, customer_id, request_number, status, currency_code, requested_by_user_id)
           VALUES ($1, $2, $3, $4, 'requested', 'NPR', $5)
           RETURNING id`,
          [
            ctx.tenantA.tenantId,
            ctx.tenantA.organizationId,
            ctx.portalA.partyId,
            'RQ-PT-' + randomUUID().slice(0, 8),
            ctx.portalA.userId,
          ],
        );
        return rows[0]!.id;
      });
      return { id };
    },
    bodies: {
      'PATCH /v1/portal/quote-requests/:id': {
        notes: 'Updated request',
        lines: [{ itemName: 'Custom item', quantity: '1' }],
      },
    },
  },
];
