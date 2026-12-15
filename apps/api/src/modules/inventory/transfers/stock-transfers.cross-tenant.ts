// Record builder of the cross-tenant suite for stock transfer routes (P7 unit S31).
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from '../../../testing/cross-tenant/builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/inventory/transfers'],
    controlRoute: 'GET /v1/inventory/transfers/:id',
    build: (ctx) =>
      inBuilderTx(ctx, ctx.tenantA, async (client) => {
        const scope = [ctx.tenantA.tenantId, ctx.tenantA.organizationId];
        const tag = `XT${randomUUID().slice(0, 8).toUpperCase()}`;
        const one = async (text: string, values: unknown[]): Promise<string> =>
          (await client.query<{ id: string }>(text, values)).rows[0]!.id;
        const unitId = await one(
          'INSERT INTO app.sales_units (tenant_id, code) VALUES ($1, $2) RETURNING id',
          [ctx.tenantA.tenantId, tag.toLowerCase()],
        );
        const categoryId = await one(
          'INSERT INTO app.catalog_categories (tenant_id, code, name) VALUES ($1, $2, $3) RETURNING id',
          [ctx.tenantA.tenantId, tag, 'Cross tenant transfer'],
        );
        const itemId = await one(
          `INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
           VALUES ($1, $2, 'Cross tenant stock', 'stock', 'none', $3, $4) RETURNING id`,
          [ctx.tenantA.tenantId, tag, unitId, categoryId],
        );
        const fromWarehouseId = await one(
          `INSERT INTO app.warehouses (tenant_id, organization_id, code, name)
           VALUES ($1, $2, $3, 'Cross tenant source') RETURNING id`,
          [...scope, `${tag}-A`],
        );
        const toWarehouseId = await one(
          `INSERT INTO app.warehouses (tenant_id, organization_id, code, name)
           VALUES ($1, $2, $3, 'Cross tenant destination') RETURNING id`,
          [...scope, `${tag}-B`],
        );
        const fromLocationId = await one(
          `INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
           VALUES ($1, $2, $3, $4, 'Cross tenant source', 'storage') RETURNING id`,
          [...scope, fromWarehouseId, `${tag}-FROM`],
        );
        const toLocationId = await one(
          `INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
           VALUES ($1, $2, $3, $4, 'Cross tenant destination', 'storage') RETURNING id`,
          [...scope, toWarehouseId, `${tag}-TO`],
        );
        const transferId = await one(
          `INSERT INTO app.stock_transfers (tenant_id, organization_id, from_warehouse_id, to_warehouse_id, created_by)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [...scope, fromWarehouseId, toWarehouseId, ctx.userA],
        );
        const lineId = await one(
          `INSERT INTO app.stock_transfer_lines (tenant_id, organization_id, stock_transfer_id, line_no,
             item_id, from_location_id, quantity)
           VALUES ($1, $2, $3, 1, $4, $5, 1) RETURNING id`,
          [...scope, transferId, itemId, fromLocationId],
        );
        return { id: transferId, lineId, toLocationId };
      }),
    bodies: {
      'PATCH /v1/inventory/transfers/:id': { note: 'Cross tenant probe', expectedVersion: 1 },
      'POST /v1/inventory/transfers/:id/dispatch': {
        dispatchedOn: '2026-12-15',
        expectedVersion: 1,
      },
      'POST /v1/inventory/transfers/:id/cancel': { expectedVersion: 1 },
    },
    body: (key, params) => {
      if (key === 'POST /v1/inventory/transfers/:id/receive') {
        return {
          receivedOn: '2026-12-15',
          expectedVersion: 1,
          lines: [{ lineId: params.lineId!, toLocationId: params.toLocationId! }],
        };
      }
      return {};
    },
  },
];
