// Record builder of the cross-tenant suite for the record comments (unit C01): one comment of tenant A, so the edit
// and remove routes of /v1/comments/:id address a real row. The subject has no FK, so no parent record is needed.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/comments'],
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      return inBuilderTx(ctx, scope, async (client) => {
        const comment = await client.query<{ id: string }>(
          `INSERT INTO app.record_comments
             (tenant_id, organization_id, subject_type, subject_id, author_user_id, body)
           VALUES ($1, $2, 'lead', $3, $4, 'Cross tenant probe') RETURNING id`,
          [scope.tenantId, scope.organizationId, randomUUID(), ctx.userA],
        );
        return { id: comment.rows[0]!.id };
      });
    },
    bodies: {
      'PATCH /v1/comments/:id': { body: 'Cross tenant probe', expectedVersion: 1 },
      'POST /v1/comments/:id/remove': { expectedVersion: 1 },
    },
  },
];
