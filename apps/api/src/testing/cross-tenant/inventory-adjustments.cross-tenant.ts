import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

async function buildAdjustment(ctx: Parameters<CrossTenantBuilder['build']>[0]) {
  const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
  return inBuilderTx(ctx, scope, async (client) => {
    const suffix = randomUUID();
    const warehouse = await client.query<{ id: string }>(
      `INSERT INTO app.warehouses (tenant_id, organization_id, code, name)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, `XT${suffix.slice(0, 12)}`, `Cross tenant ${suffix}`],
    );
    const warehouseId = warehouse.rows[0]?.id;
    if (warehouseId === undefined) throw new Error('no adjustment warehouse was written');
    const adjustment = await client.query<{ id: string }>(
      `INSERT INTO app.stock_adjustments
         (tenant_id, organization_id, reason_code, warehouse_id, requested_by)
       VALUES ($1, $2, 'correction', $3, $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, warehouseId, ctx.userA],
    );
    const id = adjustment.rows[0]?.id;
    if (id === undefined) throw new Error('no stock adjustment was written');
    return { id, scope };
  });
}

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/inventory/adjustments'],
    controlRoute: 'GET /v1/inventory/adjustments/:id',
    build: async (ctx) => {
      const { id } = await buildAdjustment(ctx);
      return { id, documentId: randomUUID() };
    },
    bodies: {
      'PATCH /v1/inventory/adjustments/:id': { expectedVersion: 1, note: 'Cross tenant probe' },
      'POST /v1/inventory/adjustments/:id/evidence': {
        filename: 'evidence.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: 1024,
      },
      'POST /v1/inventory/adjustments/:id/files': { documentId: randomUUID() },
      'POST /v1/inventory/adjustments/:id/submit': { expectedVersion: 1 },
      'POST /v1/inventory/adjustments/:id/discard': { expectedVersion: 1 },
    },
  },
];
