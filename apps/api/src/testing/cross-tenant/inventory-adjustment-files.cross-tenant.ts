import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: [
      '/v1/inventory/adjustments/:id/files',
      '/v1/inventory/adjustments/:id/evidence/:documentId/versions',
    ],
    controlRoute: 'DELETE /v1/inventory/adjustments/:id/files/:documentId',
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      return inBuilderTx(ctx, scope, async (client) => {
        const suffix = randomUUID();
        const warehouse = await client.query<{ id: string }>(
          `INSERT INTO app.warehouses (tenant_id, organization_id, code, name)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            `XF${suffix.slice(0, 12)}`,
            `Cross tenant ${suffix}`,
          ],
        );
        const warehouseId = warehouse.rows[0]?.id;
        if (warehouseId === undefined) throw new Error('no file adjustment warehouse was written');
        const adjustment = await client.query<{ id: string }>(
          `INSERT INTO app.stock_adjustments
             (tenant_id, organization_id, reason_code, warehouse_id, requested_by)
           VALUES ($1, $2, 'correction', $3, $4) RETURNING id`,
          [scope.tenantId, scope.organizationId, warehouseId, ctx.userA],
        );
        const id = adjustment.rows[0]?.id;
        if (id === undefined) throw new Error('no file adjustment was written');
        const documentId = randomUUID();
        const versionId = randomUUID();
        await client.query(
          `INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id, created_by)
           VALUES ($1, $2, $3, 'stock_adjustment', $4, $5)`,
          [documentId, scope.tenantId, scope.organizationId, id, ctx.userA],
        );
        await client.query(
          `INSERT INTO app.document_versions
             (id, tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes,
              storage_key, status)
           VALUES ($1, $2, $3, $4, 1, 'evidence.pdf', 'application/pdf', 1024, $5, 'clean')`,
          [
            versionId,
            scope.tenantId,
            scope.organizationId,
            documentId,
            `${scope.tenantId}/${versionId}`,
          ],
        );
        return { id, documentId, versionId };
      });
    },
  },
];
