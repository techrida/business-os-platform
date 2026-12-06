// Record builder of the cross-tenant suite for the template library routes (unit C11).
import type { CrossTenantBuilder } from './builder';
import { inBuilderTx } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/document-templates'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const id = await inBuilderTx(ctx, scope, async (client) => {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.document_templates (tenant_id, organization_id, document_type, name, layout)
           VALUES ($1, $2, 'quotation', 'Cross tenant probe', 'banded')
           RETURNING id`,
          [scope.tenantId, scope.organizationId],
        );
        return rows[0]!.id;
      });
      return { id };
    },
    bodies: {
      'PATCH /v1/document-templates/:id': { name: 'Cross tenant probe', expectedVersion: 1 },
      'POST /v1/document-templates/:id/publish': { expectedVersion: 1 },
      'POST /v1/document-templates/:id/set-default': { expectedVersion: 1 },
      'POST /v1/document-templates/:id/retire': { expectedVersion: 1 },
      'POST /v1/document-templates/:id/discard': { expectedVersion: 1 },
    },
  },
];
