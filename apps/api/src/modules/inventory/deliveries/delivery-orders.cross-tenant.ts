// Record builder of the cross-tenant suite for delivery order routes (P7 unit S28).
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from '../../../testing/cross-tenant/builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/inventory/delivery-orders'],
    build: (ctx) =>
      inBuilderTx(ctx, ctx.tenantA, async (client) => {
        const scope = [ctx.tenantA.tenantId, ctx.tenantA.organizationId];
        const salesOrder = await client.query<{ id: string; line_id: string }>(
          `SELECT so.id, sol.id AS line_id
           FROM app.sales_orders so
           JOIN app.sales_order_lines sol
             ON sol.tenant_id = so.tenant_id AND sol.organization_id = so.organization_id
            AND sol.sales_order_id = so.id AND sol.line_no = 1
           WHERE so.tenant_id = $1 AND so.organization_id = $2 AND so.status = 'confirmed'
           LIMIT 1`,
          scope,
        );
        const soId = salesOrder.rows[0]?.id;
        const lineId = salesOrder.rows[0]?.line_id;
        const warehouse = await client.query<{ id: string }>(
          `SELECT id FROM app.warehouses WHERE tenant_id = $1 AND organization_id = $2 LIMIT 1`,
          scope,
        );
        const whId = warehouse.rows[0]?.id;
        if (!soId || !lineId || !whId) {
          throw new Error(
            'cross-tenant delivery-orders: need confirmed SO, line and warehouse in tenant A',
          );
        }
        const item = await client.query<{ id: string }>(
          `SELECT ci.id FROM app.catalog_items ci
           WHERE ci.tenant_id = $1 AND ci.item_type = 'stock' AND ci.status = 'active' LIMIT 1`,
          [ctx.tenantA.tenantId],
        );
        const itemId = item.rows[0]?.id;
        if (!itemId) throw new Error('cross-tenant delivery-orders: need a stock item in tenant A');
        const delivery = await client.query<{ id: string }>(
          `INSERT INTO app.delivery_orders (tenant_id, organization_id, sales_order_id, customer_party_id,
             warehouse_id, ship_to, created_by)
           SELECT so.tenant_id, so.organization_id, so.id, so.customer_party_id, $3,
                  jsonb_build_object('line', '1 Test', 'city', 'Kathmandu', 'country', 'NP'),
                  $4
           FROM app.sales_orders so WHERE so.id = $2
           RETURNING id`,
          [...scope, whId, ctx.tenantA.userId],
        );
        const id = delivery.rows[0]!.id;
        await client.query(
          `INSERT INTO app.delivery_order_lines (tenant_id, organization_id, delivery_order_id, sales_order_id,
             line_no, sales_order_line_id, item_id, quantity)
           VALUES ($1, $2, $3, $4, 1, $5, $6, 1)`,
          [...scope, id, soId, lineId, itemId],
        );
        return { id };
      }),
    bodies: {
      'GET /v1/inventory/delivery-orders/:id': undefined,
      'PATCH /v1/inventory/delivery-orders/:id': {
        expectedVersion: 1,
        plannedOn: '2026-12-20',
      },
      'POST /v1/inventory/delivery-orders/:id/reserve': {
        expectedVersion: 1,
        lines: [{ lineId: randomUUID(), locationId: randomUUID() }],
      },
      'POST /v1/inventory/delivery-orders/:id/release': { expectedVersion: 1 },
      'POST /v1/inventory/delivery-orders/:id/cancel': {
        expectedVersion: 1,
        reason: 'Cross-tenant probe',
      },
    },
  },
];
