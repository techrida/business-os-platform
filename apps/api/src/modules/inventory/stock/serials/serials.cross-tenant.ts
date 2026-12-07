// Record builder of the cross-tenant suite for the serial routes (P7 unit S24).
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from '../../../../testing/cross-tenant/builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/inventory/serials'],
    build: (ctx) =>
      inBuilderTx(ctx, ctx.tenantA, async (client) => {
        const scope = [ctx.tenantA.tenantId, ctx.tenantA.organizationId];
        // The suite builds more than once in tenant A: every code and number is new per build.
        const tag = `XT${randomUUID().slice(0, 8).toUpperCase()}`;
        const one = async (text: string, values: unknown[]): Promise<string> =>
          (await client.query<{ id: string }>(text, values)).rows[0]!.id;
        const unitId = await one(
          `INSERT INTO app.sales_units (tenant_id, code) VALUES ($1, $2) RETURNING id`,
          [ctx.tenantA.tenantId, tag.toLowerCase()],
        );
        const categoryId = await one(
          `INSERT INTO app.catalog_categories (tenant_id, code, name) VALUES ($1, $2, 'Cross tenant') RETURNING id`,
          [ctx.tenantA.tenantId, tag],
        );
        const itemId = await one(
          `INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
           VALUES ($1, $2, 'Cross tenant', 'stock', 'serial', $3, $4) RETURNING id`,
          [ctx.tenantA.tenantId, tag, unitId, categoryId],
        );
        const warehouseId = await one(
          `INSERT INTO app.warehouses (tenant_id, organization_id, code, name)
           VALUES ($1, $2, $3, 'Cross tenant') RETURNING id`,
          [...scope, tag],
        );
        const locationId = await one(
          `INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
           VALUES ($1, $2, $3, 'XT1', 'Cross tenant', 'storage') RETURNING id`,
          [...scope, warehouseId],
        );
        const id = await one(
          `INSERT INTO app.stock_serials (tenant_id, organization_id, item_id, serial_no, status, warehouse_id,
             location_id, cost_npr)
           VALUES ($1, $2, $3, $4, 'in_stock', $5, $6, '1.00') RETURNING id`,
          [...scope, itemId, `SN-${tag}`, warehouseId, locationId],
        );
        return { id };
      }),
  },
];
