// Builds a draft stock count so the cross-tenant route sweep can probe every count-by-id route.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

const lineId = '00000000-0000-4000-8000-000000000001';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/inventory/counts'],
    controlRoute: 'GET /v1/inventory/counts/:id',
    build: async (ctx) =>
      inBuilderTx(
        ctx,
        { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId },
        async (client) => {
          const suffix = randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
          const warehouse = await client.query<{ id: string }>(
            `INSERT INTO app.warehouses (tenant_id, organization_id, code, name)
             VALUES ($1, $2, $3, $4)
             RETURNING id`,
            [
              ctx.tenantA.tenantId,
              ctx.tenantA.organizationId,
              `XTC${suffix}`,
              `Count warehouse ${suffix}`,
            ],
          );
          const count = await client.query<{ id: string }>(
            `INSERT INTO app.stock_counts (tenant_id, organization_id, warehouse_id, scope, created_by)
             VALUES ($1, $2, $3, $4::jsonb, $5)
             RETURNING id`,
            [
              ctx.tenantA.tenantId,
              ctx.tenantA.organizationId,
              warehouse.rows[0]!.id,
              JSON.stringify({ kind: 'all' }),
              ctx.userA,
            ],
          );
          return { id: count.rows[0]!.id };
        },
      ),
    bodies: {
      'POST /v1/inventory/counts/:id/start': { expectedVersion: 1 },
      'PUT /v1/inventory/counts/:id/lines': {
        lines: [{ lineId, countedQuantity: '0.0000' }],
      },
      'POST /v1/inventory/counts/:id/submit': { expectedVersion: 1 },
      'POST /v1/inventory/counts/:id/review': { expectedVersion: 1 },
      'POST /v1/inventory/counts/:id/cancel': { expectedVersion: 1 },
    },
  },
];
