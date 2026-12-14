// Record builder for the reorder alert purchase-request route (P7 unit S36).
import { randomUUID } from 'node:crypto';

import { createCostCenter, createDepartment } from '@bos/db';

import { inBuilderTx, type CrossTenantBuilder } from '../../../testing/cross-tenant/builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/inventory/reorder-alerts'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const { departmentId } = await createDepartment(ctx.ownerPool, scope);
      const { costCenterId } = await createCostCenter(ctx.ownerPool, scope);
      const tag = randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();

      const id = await inBuilderTx(ctx, scope, async (client) => {
        const one = async (query: string, values: unknown[]): Promise<string> => {
          const result = await client.query<{ id: string }>(query, values);
          const value = result.rows[0]?.id;
          if (value === undefined)
            throw new Error('cross-tenant: reorder fixture row was not created');
          return value;
        };
        const unitId = await one(
          'INSERT INTO app.sales_units (tenant_id, code) VALUES ($1, $2) RETURNING id',
          [scope.tenantId, `xt${tag.slice(0, 8).toLowerCase()}`],
        );
        const categoryId = await one(
          `INSERT INTO app.catalog_categories (tenant_id, code, name)
           VALUES ($1, $2, 'Cross tenant reorder') RETURNING id`,
          [scope.tenantId, `XT${tag}`],
        );
        const itemId = await one(
          `INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
           VALUES ($1, $2, 'Cross tenant reorder fixture', 'stock', 'none', $3, $4) RETURNING id`,
          [scope.tenantId, `XT${tag}`, unitId, categoryId],
        );
        const warehouseId = await one(
          `INSERT INTO app.warehouses (tenant_id, organization_id, code, name)
           VALUES ($1, $2, $3, 'Cross tenant reorder fixture') RETURNING id`,
          [scope.tenantId, scope.organizationId, `XT${tag.slice(0, 8)}`],
        );
        const ruleId = await one(
          `INSERT INTO app.stock_reorder_rules
             (tenant_id, organization_id, item_id, warehouse_id, min_quantity, reorder_quantity)
           VALUES ($1, $2, $3, $4, '1.0000', '2.0000') RETURNING id`,
          [scope.tenantId, scope.organizationId, itemId, warehouseId],
        );
        const alertId = await one(
          `INSERT INTO app.stock_reorder_alerts
             (tenant_id, organization_id, rule_id, available_at_open)
           VALUES ($1, $2, $3, '0.0000') RETURNING id`,
          [scope.tenantId, scope.organizationId, ruleId],
        );
        return alertId;
      });
      return { id, departmentId, costCenterId };
    },
    body: (_key, params) => ({
      requestType: 'goods',
      departmentId: params.departmentId,
      costCenterId: params.costCenterId,
      budgetCode: 'CROSS-TENANT',
      requiredBy: '2099-01-01',
      currency: 'NPR',
      estimatedUnitPrice: '1.00',
    }),
  },
];
