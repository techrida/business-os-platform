// Builds a draft stock transfer for the cross-tenant route checks.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder, type CrossTenantContext } from './builder';

async function build(ctx: CrossTenantContext): Promise<Readonly<Record<string, string>>> {
  return inBuilderTx(ctx, ctx.tenantA, async (client) => {
    const suffix = randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
    const warehouseIds: string[] = [];
    for (const [codePrefix, label] of [
      ['XTA', 'Transfer source'],
      ['XTB', 'Transfer destination'],
    ] as const) {
      const warehouse = await client.query<{ id: string }>(
        `INSERT INTO app.warehouses (tenant_id, organization_id, code, name)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [
          ctx.tenantA.tenantId,
          ctx.tenantA.organizationId,
          `${codePrefix}${suffix}`,
          `${label} ${suffix}`,
        ],
      );
      warehouseIds.push(warehouse.rows[0]!.id);
    }
    const transfer = await client.query<{ id: string }>(
      `INSERT INTO app.stock_transfers
         (tenant_id, organization_id, from_warehouse_id, to_warehouse_id, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [
        ctx.tenantA.tenantId,
        ctx.tenantA.organizationId,
        warehouseIds[0],
        warehouseIds[1],
        ctx.userA,
      ],
    );
    return { id: transfer.rows[0]!.id };
  });
}

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/inventory/transfers'],
    controlRoute: 'GET /v1/inventory/transfers/:id',
    build,
  },
];
