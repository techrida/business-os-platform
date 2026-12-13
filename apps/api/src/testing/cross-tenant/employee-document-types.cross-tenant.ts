// Record builder of the cross-tenant suite for the employee document type routes (P7 unit H07): one active type in
// tenant A, with its own name per build, and a valid PATCH body so tenant B's 404 comes from the scoped lookup.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/people/document-types'],
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      return inBuilderTx(ctx, scope, async (client) => {
        // The suite builds more than once: every build gets its own active name.
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.employee_document_types
             (tenant_id, organization_id, name, default_visibility, tracks_expiry, retention_class)
           VALUES ($1, $2, $3, 'hr_only', false, 'employment_file')
           RETURNING id`,
          [scope.tenantId, scope.organizationId, `Cross tenant type ${randomUUID().slice(0, 8)}`],
        );
        const id = rows[0]?.id;
        if (id === undefined) throw new Error('no document type was written');
        return { id };
      });
    },
    bodies: {
      'PATCH /v1/people/document-types/:id': {
        expectedVersion: 1,
        type: { name: 'Cross tenant probe' },
      },
    },
  },
];
