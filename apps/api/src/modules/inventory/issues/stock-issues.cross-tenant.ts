// Real fixture builder for the cross-tenant suite (P7 unit S30).
import { randomUUID } from 'node:crypto';

import { createDepartment } from '@bos/db';

import { inBuilderTx, type CrossTenantBuilder } from '../../../testing/cross-tenant/builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/inventory/issues'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const { departmentId } = await createDepartment(ctx.ownerPool, scope);
      return inBuilderTx(ctx, scope, async (client) => {
        const tag = randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
        const one = async (query: string, values: unknown[]): Promise<string> => {
          const result = await client.query<{ id: string }>(query, values);
          const id = result.rows[0]?.id;
          if (id === undefined)
            throw new Error('cross-tenant: stock issue fixture row was not created');
          return id;
        };
        const unitId = await one(
          'INSERT INTO app.sales_units (tenant_id, code) VALUES ($1, $2) RETURNING id',
          [scope.tenantId, 'xt' + tag.slice(0, 8).toLowerCase()],
        );
        const categoryId = await one(
          'INSERT INTO app.catalog_categories (tenant_id, code, name) VALUES ($1, $2, $3) RETURNING id',
          [scope.tenantId, tag, 'Cross tenant issue category'],
        );
        const itemId = await one(
          'INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
          [scope.tenantId, tag, 'Cross tenant issue item', 'stock', 'none', unitId, categoryId],
        );
        const warehouseId = await one(
          'INSERT INTO app.warehouses (tenant_id, organization_id, code, name) VALUES ($1, $2, $3, $4) RETURNING id',
          [scope.tenantId, scope.organizationId, tag.slice(0, 8), 'Cross tenant issue warehouse'],
        );
        const locationId = await one(
          'INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
          [scope.tenantId, scope.organizationId, warehouseId, 'MAIN', 'Main', 'storage'],
        );
        const id = await one(
          'INSERT INTO app.stock_issues (tenant_id, organization_id, purpose, department_id, warehouse_id, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
          [
            scope.tenantId,
            scope.organizationId,
            'internal_use',
            departmentId,
            warehouseId,
            ctx.userA,
          ],
        );
        const lineId = await one(
          'INSERT INTO app.stock_issue_lines (tenant_id, organization_id, stock_issue_id, line_no, item_id, location_id, quantity) VALUES ($1, $2, $3, 1, $4, $5, $6) RETURNING id',
          [scope.tenantId, scope.organizationId, id, itemId, locationId, '1.0000'],
        );
        return { id, lineId };
      });
    },
    body: (key, params) => {
      if (key === 'POST /v1/inventory/issues/:id/reverse') {
        return {
          reason: 'Cross tenant probe',
          occurredOn: '2026-12-15',
          lines: [{ issueLineId: params.lineId, quantity: '1' }],
        };
      }
      if (key === 'POST /v1/inventory/issues/:id/post') {
        return { occurredOn: '2026-12-15', expectedVersion: 1 };
      }
      if (
        key === 'POST /v1/inventory/issues/:id/discard' ||
        key === 'PATCH /v1/inventory/issues/:id'
      ) {
        return { expectedVersion: 1, reason: 'Cross tenant probe' };
      }
      return {};
    },
  },
];
