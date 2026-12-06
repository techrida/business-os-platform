// Record builder of the cross-tenant suite for the audit event detail route (X-S01).
import { createDepartment } from '@bos/db';

import type { CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/audit/events'],
    build: async (ctx) => {
      // Any audited insert in tenant A writes an audit event; a department is the smallest one.
      const { departmentId } = await createDepartment(ctx.ownerPool, {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      });
      const { rows } = await ctx.ownerPool.query<{ id: string }>(
        `SELECT id::text AS id FROM audit.audit_events
          WHERE tenant_id = $1 AND entity_id = $2
          ORDER BY id DESC LIMIT 1`,
        [ctx.tenantA.tenantId, departmentId],
      );
      const id = rows[0]?.id;
      if (id === undefined) throw new Error('no audit event was written for the department');
      return { id };
    },
  },
];
